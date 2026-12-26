import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../src/config.ts';
import { fingerprint, loadState, saveState } from '../src/queue/queue.ts';
import { uploadNext } from '../src/services/upload-next.ts';

async function setup(files: Record<string, string>): Promise<Config> {
  const dir = await mkdtemp(join(tmpdir(), 'yt-upload-'));
  const queueDir = join(dir, 'queue');
  const tokenPath = join(dir, 'token.json');
  await writeFile(
    tokenPath,
    JSON.stringify({ accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 }),
  );
  await mkdir(queueDir);
  await Promise.all(
    Object.entries(files).map(([name, body]) => writeFile(join(queueDir, name), body)),
  );
  return {
    clientId: 'id',
    clientSecret: 's',
    port: 5317,
    queueDir,
    topicsDir: queueDir,
    tokenPath,
    whisperModel: '',
  };
}

// Stands in for the two calls of a resumable upload and the thumbnail call.
function fakeYouTube(
  options: { failUpload?: boolean; failThumbnail?: boolean; uploadStatus?: string } = {},
) {
  return mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('uploadType=resumable')) {
      return new Response(null, { status: 200, headers: { location: 'https://upload.test/s1' } });
    }
    if (url === 'https://upload.test/s1') {
      return options.failUpload
        ? Response.json({ error: { message: 'Backend error' } }, { status: 500 })
        : Response.json({ id: 'vid123' });
    }
    if (url.includes('thumbnails/set')) {
      return Response.json({}, { status: options.failThumbnail ? 401 : 200 });
    }
    if (url.includes('/videos?part=status&id=')) {
      return Response.json({ items: [{ status: { uploadStatus: options.uploadStatus } }] });
    }
    throw new Error(`Unexpected request to ${url}`);
  });
}

afterEach(() => mock.restoreAll());

test('uploads the first two videos, then deletes their files once YouTube has processed it', async () => {
  const config = await setup({
    '1-recap.mp4': 'video',
    '1-recap.json': JSON.stringify({ title: 'Recap', thumbnail: '1-recap.png' }),
    '1-recap.png': 'image',
    '2-top10.mp4': 'video',
    '2-top10.json': JSON.stringify({ title: 'Top 10' }),
    '3-finale.mp4': 'last video',
    '3-finale.json': JSON.stringify({ title: 'Finale' }),
  });
  const fetchMock = fakeYouTube({ uploadStatus: 'processed' });
  const lines: string[] = [];

  await uploadNext(config, (line) => lines.push(line));
  assert.equal(fetchMock.mock.callCount(), 5);
  assert.equal((await readdir(config.queueDir)).length, 8);

  await uploadNext(config, () => {});
  assert.deepEqual((await readdir(config.queueDir)).sort(), [
    '3-finale.json',
    '3-finale.mp4',
    'state.json',
  ]);
  const { file, ...saved } = (await loadState(config.queueDir))['1-recap.mp4']!;
  assert.ok(file);
  assert.deepEqual(saved, { status: 'cleaned', videoId: 'vid123' });
  assert.ok(lines.includes('Uploaded: https://youtu.be/vid123'));
});

test('a failed upload keeps the files and records the error', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  fakeYouTube({ failUpload: true });

  await assert.rejects(
    uploadNext(config, () => {}, { retryDelays: [] }),
    /Backend error/,
  );

  assert.deepEqual((await readdir(config.queueDir)).sort(), ['a.json', 'a.mp4', 'state.json']);
  const state = (await loadState(config.queueDir))['a.mp4'];
  assert.equal(state?.status, 'failed');
  assert.equal(state?.status === 'failed' && state.session?.url, 'https://upload.test/s1');
});

test('an upload interrupted last run is retried', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  await saveState(config.queueDir, {
    'a.mp4': {
      status: 'uploading',
      attempts: 1,
      file: await fingerprint(join(config.queueDir, 'a.mp4')),
    },
  });
  fakeYouTube();

  await uploadNext(config, () => {});

  assert.equal((await loadState(config.queueDir))['a.mp4']?.status, 'uploaded');
});

test('a second run at the same time is refused and the video goes out once', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  const fetchMock = fakeYouTube();

  const results = await Promise.allSettled([
    uploadNext(config, () => {}),
    uploadNext(config, () => {}),
  ]);

  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(fetchMock.mock.callCount(), 2);
});

async function uploadedQueue(thumbnailSet: boolean) {
  const config = await setup({
    'a.mp4': 'video',
    'a.json': JSON.stringify({ title: 'A', thumbnail: 'a.png' }),
    'a.png': 'image',
  });
  const file = await fingerprint(join(config.queueDir, 'a.mp4'));
  await saveState(config.queueDir, {
    'a.mp4': { status: 'uploaded', videoId: 'v1', file, ...(thumbnailSet && { thumbnailSet }) },
  });
  return config;
}

test('files stay while YouTube is processing, and when processing fails', async () => {
  for (const [uploadStatus, status] of [
    ['uploaded', 'uploaded'],
    ['rejected', 'failed'],
  ] as const) {
    const config = await uploadedQueue(true);
    fakeYouTube({ uploadStatus });
    await uploadNext(config, () => {});
    assert.equal((await loadState(config.queueDir))['a.mp4']?.status, status);
    assert.equal((await readdir(config.queueDir)).length, 4);
    mock.restoreAll();
  }
});

test('a video YouTube does not list keeps its files and its id', async () => {
  const config = await uploadedQueue(true);
  mock.method(globalThis, 'fetch', async () => Response.json({ items: [] }));
  const lines: string[] = [];
  await uploadNext(config, (line) => lines.push(line));
  assert.ok(lines.some((l) => l.includes("isn't on the channel")));
  const saved = (await loadState(config.queueDir))['a.mp4'];
  assert.ok(saved?.status === 'uploaded' && saved.videoId === 'v1');
  assert.equal((await readdir(config.queueDir)).length, 4);
});

test('a clean-up that fails halfway is finished by the next run', async () => {
  const config = await uploadedQueue(true);
  const thumbnail = join(config.queueDir, 'a.png');
  // A folder can't be deleted as a file, like one another program has open.
  await rm(thumbnail);
  await mkdir(thumbnail);
  fakeYouTube({ uploadStatus: 'processed' });
  await uploadNext(config, () => {});
  assert.deepEqual((await readdir(config.queueDir)).sort(), [
    'a.json',
    'a.mp4',
    'a.png',
    'state.json',
  ]);
  await rm(thumbnail, { recursive: true });
  await uploadNext(config, () => {});
  assert.deepEqual(await readdir(config.queueDir), ['state.json']);
});

test('a thumbnail that never reached YouTube is kept', async () => {
  const config = await uploadedQueue(false);
  fakeYouTube({ uploadStatus: 'processed' });
  await uploadNext(config, () => {});
  assert.deepEqual((await readdir(config.queueDir)).sort(), ['a.png', 'state.json']);
});

test('a thumbnail another video uses is kept', async () => {
  const config = await uploadedQueue(true);
  await writeFile(join(config.queueDir, 'b.mp4'), 'video');
  await writeFile(join(config.queueDir, 'b.json'), '{"title":"B","thumbnail":"a.png"}');
  fakeYouTube({ uploadStatus: 'processed' });
  await uploadNext(config, () => {});
  assert.deepEqual((await readdir(config.queueDir)).sort(), [
    'a.png',
    'b.json',
    'b.mp4',
    'state.json',
  ]);
});

test('a failed thumbnail leaves the video uploaded without thumbnailSet', async () => {
  const config = await setup({
    'a.mp4': 'video',
    'a.json': JSON.stringify({ title: 'A', thumbnail: 'a.png' }),
    'a.png': 'image',
  });
  fakeYouTube({ failThumbnail: true });
  await uploadNext(config, () => {});
  const saved = (await loadState(config.queueDir))['a.mp4'];
  assert.ok(saved?.status === 'uploaded' && saved.thumbnailSet === undefined);
});

test('a clean-up that fails does not stop the next upload', async () => {
  const config = await uploadedQueue(true);
  await writeFile(join(config.queueDir, 'b.mp4'), 'video');
  await writeFile(join(config.queueDir, 'b.json'), '{"title":"B"}');
  const fetchMock = fakeYouTube();
  const youTube = globalThis.fetch;
  mock.method(globalThis, 'fetch', async (input: string) => {
    if (input.includes('part=status&id=')) throw new TypeError('fetch failed');
    return youTube(input);
  });
  const lines: string[] = [];
  await uploadNext(config, (line) => lines.push(line));
  assert.ok(lines.some((l) => l.startsWith("Warning: a.mp4 wasn't cleaned up")));
  assert.ok(lines.includes('Uploaded: https://youtu.be/vid123'));
  assert.equal(fetchMock.mock.callCount(), 2);
});

test('a video renamed after its upload is not sent again', async () => {
  const config = await setup({ '1.mp4': 'video', '1.json': JSON.stringify({ title: 'A' }) });
  const fetchMock = fakeYouTube();
  await uploadNext(config, () => {});
  const sent = fetchMock.mock.callCount();
  for (const ext of ['mp4', 'json']) {
    await rename(join(config.queueDir, `1.${ext}`), join(config.queueDir, `2.${ext}`));
  }
  await uploadNext(config, () => {});
  // One more call: the check whether YouTube has processed it.
  assert.equal(fetchMock.mock.callCount(), sent + 1);
});

test('a video that changed after its upload is neither sent nor deleted', async () => {
  const config = await uploadedQueue(true);
  await utimes(join(config.queueDir, 'a.mp4'), 1, 1);
  const fetchMock = fakeYouTube({ uploadStatus: 'processed' });
  await assert.rejects(
    uploadNext(config, () => {}),
    /changed after it was uploaded/,
  );
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.ok((await readdir(config.queueDir)).includes('a.mp4'));
});

test('a new video that reuses the name of a deleted one is uploaded', async () => {
  const config = await setup({ 'a.mp4': 'new video', 'a.json': JSON.stringify({ title: 'New' }) });
  await saveState(config.queueDir, {
    'a.mp4': { status: 'cleaned', videoId: 'old', file: '5-1' },
  });
  fakeYouTube();
  await uploadNext(config, () => {});
  const saved = (await loadState(config.queueDir))['a.mp4'];
  assert.ok(saved && 'videoId' in saved && saved.videoId === 'vid123');
});

test('an uploaded entry with no fingerprint never deletes the video', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  await saveState(config.queueDir, { 'a.mp4': { status: 'uploaded', videoId: 'old' } });
  const fetchMock = fakeYouTube();
  await uploadNext(config, () => {});
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.ok((await readdir(config.queueDir)).includes('a.mp4'));
});

test('a video with a past publishAt is skipped and the next one goes out', async () => {
  const config = await setup({
    '1.mp4': 'video',
    '1.json': JSON.stringify({ title: 'Late', publishAt: '2020-01-01T00:00:00Z' }),
    '2.mp4': 'video',
    '2.json': JSON.stringify({ title: 'Next' }),
  });
  fakeYouTube();
  const lines: string[] = [];
  await uploadNext(config, (line) => lines.push(line));
  assert.ok(lines.some((l) => l.startsWith('Skipped 1.mp4.')));
  assert.ok(lines.includes('Uploading 2.mp4...'));
  await assert.rejects(
    uploadNext(config, () => {}),
    /must be in the future/,
  );
});

test('a video that finished uploading before a crash is not sent again', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  const file = await fingerprint(join(config.queueDir, 'a.mp4'));
  const session = { url: 'https://upload.test/s1', meta: 'old' };
  await saveState(config.queueDir, {
    'a.mp4': { status: 'uploading', attempts: 1, session, file },
  });
  const fetchMock = fakeYouTube();
  const lines: string[] = [];
  await uploadNext(config, (line) => lines.push(line));
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.ok(lines.includes('Uploaded: https://youtu.be/vid123'));
});

test('running out of quota does not use up attempts', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 }),
  );
  for (let i = 0; i < 4; i++) {
    await assert.rejects(
      uploadNext(config, () => {}),
      /quota/,
    );
  }
  const saved = (await loadState(config.queueDir))['a.mp4'];
  assert.equal(saved?.status === 'failed' && saved.attempts, 0);
});

test('two videos go out in one run, each into its playlist', async () => {
  const files: Record<string, string> = {};
  for (const [name, playlist] of [
    ['1-sea', 'Origins'],
    ['1-sea-taglish', 'Pinagmulan'],
    ['2-moon-taglish', 'Pinagmulan'],
  ]) {
    files[`${name}.mp4`] = `video ${name}`;
    files[`${name}.json`] = JSON.stringify({ title: name, playlist });
  }
  const config = await setup(files);
  const youTube = fakeYouTube();
  const upload = globalThis.fetch;
  const made: string[] = [];
  const added: string[] = [];
  mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const body = () => JSON.parse(String(init?.body));
    if (input.includes('/playlists?part=snippet&mine')) {
      return Response.json({ items: [{ id: 'P1', snippet: { title: 'Origins' } }] });
    }
    if (input.includes('/playlists?')) {
      made.push(body().snippet.title);
      return Response.json({ id: 'P2' });
    }
    if (input.includes('/playlistItems?part=id')) return Response.json({ items: [] });
    if (input.includes('/playlistItems?')) {
      added.push(body().snippet.playlistId);
      return Response.json({ id: 'x' });
    }
    return upload(input, init);
  });
  await uploadNext(config, () => {});
  assert.equal(youTube.mock.callCount(), 4);
  assert.deepEqual(made, ['Pinagmulan']);
  assert.deepEqual(added.sort(), ['P1', 'P2']);
  const state = await loadState(config.queueDir);
  assert.deepEqual(Object.keys(state).sort(), ['1-sea-taglish.mp4', '1-sea.mp4']);
  assert.ok(Object.values(state).every((s) => s.status === 'uploaded' && s.playlistSet));
});

test('a playlist problem leaves the video uploaded', async () => {
  const config = await setup({
    'a.mp4': 'video',
    'a.json': JSON.stringify({ title: 'A', playlist: 'Origins' }),
  });
  fakeYouTube();
  const lines: string[] = [];
  await uploadNext(config, (line) => lines.push(line));
  assert.equal((await loadState(config.queueDir))['a.mp4']?.status, 'uploaded');
  assert.ok(lines.some((l) => l.includes("isn't in its playlist yet")));
});

test('the dashboard sends only the video the user confirmed', async () => {
  const config = await setup({
    '1-a.mp4': 'video',
    '1-a.json': JSON.stringify({ title: 'A' }),
    '1-a-taglish.mp4': 'video 2',
    '1-a-taglish.json': JSON.stringify({ title: 'A' }),
  });
  fakeYouTube();
  await uploadNext(config, () => {}, { expected: '1-a.mp4' });
  assert.deepEqual(Object.keys(await loadState(config.queueDir)), ['1-a.mp4']);
});
