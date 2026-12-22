import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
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
  return { clientId: 'id', clientSecret: 's', port: 5317, queueDir, tokenPath };
}

// Stands in for the two calls of a resumable upload and the thumbnail call.
function fakeYouTube(options: { failUpload?: boolean } = {}) {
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
    if (url.includes('thumbnails/set')) return Response.json({});
    throw new Error(`Unexpected request to ${url}`);
  });
}

afterEach(() => mock.restoreAll());

test('uploads the first video, sets its thumbnail and deletes its files', async () => {
  const config = await setup({
    '1-recap.mp4': 'video',
    '1-recap.json': JSON.stringify({ title: 'Recap', thumbnail: '1-recap.png' }),
    '1-recap.png': 'image',
    '2-top10.mp4': 'video',
    '2-top10.json': JSON.stringify({ title: 'Top 10' }),
  });
  const fetchMock = fakeYouTube();
  const lines: string[] = [];

  await uploadNext(config, (line) => lines.push(line));

  assert.equal(fetchMock.mock.callCount(), 3);
  assert.deepEqual((await readdir(config.queueDir)).sort(), [
    '2-top10.json',
    '2-top10.mp4',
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

  assert.equal((await loadState(config.queueDir))['a.mp4']?.status, 'cleaned');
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

test('leftover files from an uploaded item are cleaned without uploading again', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  await saveState(config.queueDir, {
    'a.mp4': {
      status: 'uploaded',
      videoId: 'old',
      file: await fingerprint(join(config.queueDir, 'a.mp4')),
    },
  });
  const fetchMock = fakeYouTube();

  await uploadNext(config, () => {});

  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(await readdir(config.queueDir), ['state.json']);
});

test('a new video that reuses an old name is uploaded, not deleted', async () => {
  const config = await setup({ 'a.mp4': 'new video', 'a.json': JSON.stringify({ title: 'New' }) });
  await saveState(config.queueDir, {
    'a.mp4': { status: 'uploaded', videoId: 'old', file: '5-1' },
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
