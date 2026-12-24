import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Config } from '../src/config.ts';
import { fingerprint, saveState } from '../src/queue/queue.ts';
import { checkRequest, createDashboard } from '../src/web/server.ts';

const ok = {
  method: 'GET',
  host: '127.0.0.1:5317',
  origin: undefined,
  contentType: undefined,
  path: '/api/progress',
  site: undefined,
};
const post = {
  ...ok,
  method: 'POST',
  host: '127.0.0.1:5317',
  origin: 'http://127.0.0.1:5317',
  contentType: 'application/json',
};

test('checkRequest allows the dashboard’s own requests', () => {
  assert.equal(checkRequest(ok, 5317), null);
  assert.equal(checkRequest({ ...ok, host: 'localhost:5317' }, 5317), null);
  assert.equal(checkRequest(post, 5317), null);
});

test('checkRequest refuses a foreign Host', () => {
  assert.equal(checkRequest({ ...ok, host: 'evil.test:5317' }, 5317), 'Unknown host.');
  assert.equal(checkRequest({ ...ok, host: undefined }, 5317), 'Unknown host.');
});

test('checkRequest refuses POSTs from other origins or without JSON', () => {
  assert.match(checkRequest({ ...post, origin: 'https://evil.test' }, 5317) ?? '', /dashboard/);
  assert.match(checkRequest({ ...post, origin: undefined }, 5317) ?? '', /dashboard/);
  assert.equal(checkRequest({ ...post, contentType: 'text/plain' }, 5317), 'Send JSON.');
  assert.equal(checkRequest({ ...post, method: 'DELETE' }, 5317), 'Method not allowed.');
});

test('checkRequest refuses API reads from other sites but lets them link to the page', () => {
  assert.equal(checkRequest({ ...ok, site: 'same-origin' }, 5317), null);
  assert.equal(checkRequest({ ...ok, site: 'none' }, 5317), null);
  for (const site of ['cross-site', 'same-site']) {
    assert.match(checkRequest({ ...ok, site }, 5317) ?? '', /dashboard/);
  }
  assert.equal(checkRequest({ ...ok, path: '/', site: 'cross-site' }, 5317), null);
});

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  mock.restoreAll();
});

async function start(files: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'yt-web-'));
  const queueDir = join(dir, 'queue');
  const tokenPath = join(dir, 'token.json');
  await writeFile(
    tokenPath,
    JSON.stringify({ accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 }),
  );
  await mkdir(queueDir);
  for (const [name, body] of Object.entries(files)) await writeFile(join(queueDir, name), body);
  const config: Config = {
    clientId: 'id',
    clientSecret: 's',
    port: 0,
    queueDir,
    topicsDir: queueDir,
    tokenPath,
    whisperModel: '',
  };

  // Keep a handle on the real fetch: the YouTube stub must not catch the test's own requests.
  const realFetch = globalThis.fetch;
  const server = createDashboard(config, () => {});
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = () => server.close();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, body?: unknown, headers = {}) =>
    realFetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin: base, 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { config, call };
}

test('GET /api/queue lists entries with their slot', async () => {
  const { call } = await start({ 'a.mp4': 'v', 'a.json': '{"title":"A"}' });
  const res = await call('/api/queue');
  assert.equal(res.status, 200);
  const body = (await res.json()) as { entries: { name: string; slot: number }[] };
  assert.deepEqual(
    body.entries.map((e) => [e.name, e.slot]),
    [['a.mp4', 0]],
  );
});

test('the page and its scripts are served with a CSP; other paths are 404', async () => {
  const { call } = await start();
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.equal((await call('/../package.json')).status, 404);
});

test('a doubled slash does not get another site past the check', async () => {
  const { call } = await start();
  const fetchMock = mock.method(globalThis, 'fetch', async () => Response.json({}));
  const foreign = { 'sec-fetch-site': 'cross-site' };
  assert.equal((await call('//x/api/progress', undefined, foreign)).status, 403);
  assert.equal((await call('//')).status, 400);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('a missing page file gives a 500 and the dashboard keeps running', async () => {
  const { call } = await start();
  const readFile = mock.method(fs, 'readFile', async () => {
    throw new Error('ENOENT');
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await call('/styles.css')).status, 500);
  } finally {
    readFile.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal((await call('/styles.css')).status, 200);
});

test('retrying a video that has not failed returns the error shape', async () => {
  const { call } = await start({ 'a.mp4': 'v', 'a.json': '{"title":"A"}' });
  const res = await call('/api/retry', { name: 'a.mp4' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'a.mp4 is queued, not failed.' });
});

test('retry puts a failed video back in the queue', async () => {
  const { config, call } = await start({ 'a.mp4': 'v', 'a.json': '{"title":"A"}' });
  const file = await fingerprint(join(config.queueDir, 'a.mp4'));
  await saveState(config.queueDir, {
    'a.mp4': { status: 'failed', attempts: 3, error: 'Bad', file },
  });
  const res = await call('/api/retry', { name: 'a.mp4' });
  assert.deepEqual(await res.json(), { lines: ['a.mp4 is back in the queue.'] });
});

test('an interrupted upload can be resumed, or retried after its last try', async () => {
  const { config, call } = await start({ 'a.mp4': 'v', 'a.json': '{"title":"A"}' });
  const file = await fingerprint(join(config.queueDir, 'a.mp4'));
  const slotAfter = async (attempts: number) => {
    await saveState(config.queueDir, { 'a.mp4': { status: 'uploading', attempts, file } });
    const body = (await (await call('/api/queue')).json()) as {
      entries: { slot: number | null }[];
    };
    return body.entries[0]?.slot;
  };
  assert.equal(await slotAfter(1), 0);
  assert.equal(await slotAfter(3), null);
  assert.equal((await call('/api/retry', { name: 'a.mp4' })).status, 200);
});

test('a second upload while one is running gets 409', async () => {
  const { call } = await start({ 'a.mp4': 'v', 'a.json': '{"title":"A"}' });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('uploadType=resumable')) {
      await held;
      return new Response(null, { status: 200, headers: { location: 'https://upload.test/s1' } });
    }
    if (url === 'https://upload.test/s1') return Response.json({ id: 'vid1' });
    throw new Error(`Unexpected request to ${url}`);
  });

  const first = call('/api/upload', { name: 'a.mp4' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const second = await call('/api/upload', { name: 'a.mp4' });
  assert.equal(second.status, 409);

  release();
  const done = (await (await first).json()) as { lines: string[] };
  assert.ok(done.lines.includes('Uploaded: https://youtu.be/vid1'));
});

test('nothing is sent when the confirmed video is no longer next', async () => {
  const { call } = await start({ 'b.mp4': 'v', 'b.json': '{"title":"B"}' });
  const fetchMock = mock.method(globalThis, 'fetch', async () => Response.json({}));
  const res = await call('/api/upload', { name: 'a.mp4' });
  assert.equal(res.status, 409);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal((await call('/api/upload', {})).status, 400);
});

test('GET /api/progress returns tiers with an outlook, the focus and 365 days', async () => {
  const { call } = await start();
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/channels')) {
      return Response.json({
        items: [
          {
            statistics: { subscriberCount: '120' },
            contentDetails: { relatedPlaylists: { uploads: 'UU1' } },
          },
        ],
      });
    }
    if (url.pathname.endsWith('/playlistItems')) return Response.json({ items: [] });
    if (url.pathname.endsWith('/reports')) return Response.json({});
    throw new Error(`Unexpected request to ${url}`);
  });
  const res = await call('/api/progress');
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    tiers: { required: { outlook: string }[] }[];
    focus: { name: string };
    daily: unknown[];
  };
  assert.match(body.tiers[0]?.required[0]?.outlook ?? '', /^Not growing now/);
  assert.equal(body.focus.name, 'Public uploads (90 days)');
  assert.equal(body.daily.length, 365);
});
