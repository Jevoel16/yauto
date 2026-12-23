import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMetadata } from '../src/queue/metadata.ts';
import { uploadVideo, type UploadJob } from '../src/youtube/upload.ts';

const VIDEO = '0123456789';
type Put = { range: string | undefined; body: string };
type Reply = (res: ServerResponse, req: IncomingMessage) => void;

const complete: Reply = (res) => res.end(JSON.stringify({ id: 'vid1' }));
const dropped: Reply = (_, req) => req.socket.destroy();
const status =
  (code: number, headers = {}): Reply =>
  (res) =>
    res.writeHead(code, headers).end('{}');

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server?.closeAllConnections();
  mock.restoreAll();
});

// A real HTTP server plays the upload session and answers each PUT with the next reply.
async function setup(replies: Reply[], job: Partial<UploadJob> = {}) {
  const puts: Put[] = [];
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    puts.push({ range: req.headers['content-range'], body });
    const reply = replies.shift();
    assert.ok(reply, 'more requests than expected');
    reply(res, req);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/session`;

  const opened: string[] = [];
  const realFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input.startsWith(url)) return realFetch(input, init);
    opened.push(input);
    return new Response(null, { headers: { location: url } });
  });

  const videoPath = join(await mkdtemp(join(tmpdir(), 'yt-send-')), 'a.mp4');
  await writeFile(videoPath, VIDEO);
  const meta = parseMetadata({ title: 'A' });
  assert.ok(meta.ok);
  const saved: (string | null)[] = [];
  const run = () =>
    uploadVideo({
      getToken: async () => 't',
      videoPath,
      getMetadata: async () => meta.value,
      saveSession: async (value) => void saved.push(value),
      retryDelays: [0, 0],
      ...job,
      ...(job.resume && { resume: { ...job.resume, url } }),
    });
  return { run, puts, opened, saved, url };
}

test('saves the session, then sends the whole file', async () => {
  const { run, puts, saved, url } = await setup([complete]);
  assert.equal(await run(), 'vid1');
  assert.deepEqual(saved, [url]);
  assert.deepEqual(puts, [{ range: undefined, body: VIDEO }]);
});

test('a reply lost after the last byte does not send the video again', async () => {
  const { run, puts, opened } = await setup([dropped, complete]);
  assert.equal(await run(), 'vid1');
  assert.equal(opened.length, 1);
  assert.deepEqual(puts[1], { range: 'bytes */10', body: '' });
});

test('continues from the last byte YouTube has', async () => {
  const has4 = status(308, { range: 'bytes=0-3' });
  const { run, puts } = await setup([has4, has4, complete]);
  assert.equal(await run(), 'vid1');
  assert.deepEqual(puts[2], { range: 'bytes 4-9/10', body: '456789' });
});

test('a session from an earlier run that finished returns its video', async () => {
  const { run, opened, puts } = await setup([complete], { resume: { url: '', canResume: false } });
  assert.equal(await run(), 'vid1');
  assert.equal(opened.length, 0);
  assert.equal(puts.length, 1);
});

test('a refused check does not send the video again', async () => {
  const { run, opened, saved, puts } = await setup([status(403)], {
    resume: { url: '', canResume: true },
  });
  await assert.rejects(run(), /403.*wasn't sent again/);
  assert.equal(opened.length, 0);
  assert.equal(puts.length, 1);
  assert.deepEqual(saved, []);
});

test('opens a new session when the old one is gone or the metadata changed', async () => {
  for (const [first, canResume] of [
    [status(404), true],
    [status(410), true],
    [status(308, { range: 'bytes=0-3' }), false],
  ] as const) {
    const { run, opened, saved, puts, url } = await setup([first, complete], {
      resume: { url: '', canResume },
    });
    assert.equal(await run(), 'vid1');
    assert.equal(opened.length, 1);
    assert.deepEqual(saved, [null, url]);
    assert.equal(puts[1]?.body, VIDEO);
    server?.close();
    mock.restoreAll();
  }
});

test('gives up after the last retry, and at once on a refusal', async () => {
  const down = await setup([status(500), status(503), status(503)]);
  await assert.rejects(down.run(), /503/);
  assert.equal(down.puts.length, 3);
  server?.close();
  mock.restoreAll();

  const refused = await setup([status(400)]);
  await assert.rejects(refused.run(), /400/);
  assert.equal(refused.puts.length, 1);
});
