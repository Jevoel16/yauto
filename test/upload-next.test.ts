import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../src/config.ts';
import { loadState, saveState } from '../src/queue/queue.ts';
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
  assert.deepEqual((await loadState(config.queueDir))['1-recap.mp4'], {
    status: 'cleaned',
    videoId: 'vid123',
  });
  assert.ok(lines.includes('Uploaded: https://youtu.be/vid123'));
});

test('a failed upload keeps the files and records the error', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  fakeYouTube({ failUpload: true });

  await assert.rejects(
    uploadNext(config, () => {}),
    /Backend error/,
  );

  assert.deepEqual((await readdir(config.queueDir)).sort(), ['a.json', 'a.mp4', 'state.json']);
  const state = (await loadState(config.queueDir))['a.mp4'];
  assert.equal(state?.status, 'failed');
});

test('an upload interrupted last run is retried', async () => {
  const config = await setup({ 'a.mp4': 'video', 'a.json': JSON.stringify({ title: 'A' }) });
  await saveState(config.queueDir, { 'a.mp4': { status: 'uploading', attempts: 1 } });
  fakeYouTube();

  await uploadNext(config, () => {});

  assert.deepEqual((await loadState(config.queueDir))['a.mp4'], {
    status: 'cleaned',
    videoId: 'vid123',
  });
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
  await saveState(config.queueDir, { 'a.mp4': { status: 'uploaded', videoId: 'old' } });
  const fetchMock = fakeYouTube();

  await uploadNext(config, () => {});

  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(await readdir(config.queueDir), ['state.json']);
});
