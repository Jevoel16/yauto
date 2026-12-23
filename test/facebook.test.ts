import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { PERMISSIONS, choosePage, connectFacebook, loginPath } from '../src/facebook/auth.ts';
import { parseInfo, postKind } from '../src/facebook/format.ts';
import { readStatus } from '../src/facebook/publish.ts';

afterEach(() => mock.restoreAll());

const page = { id: '7', name: 'P', access_token: 'page', tasks: ['CREATE_CONTENT'] };

test('config needs both Facebook keys or neither', () => {
  const env = { YT_CLIENT_ID: 'i', YT_CLIENT_SECRET: 's' };
  assert.equal(loadConfig(env).facebook, undefined);
  assert.throws(() => loadConfig({ ...env, FB_APP_ID: '1' }), /both/);
  assert.deepEqual(loadConfig({ ...env, FB_APP_ID: '1', FB_APP_SECRET: 'x' }).facebook, {
    appId: '1',
    appSecret: 'x',
  });
});

test('asks which Page to use when there are several', () => {
  const other = { ...page, id: '8' };
  assert.equal(choosePage([page], undefined), page);
  assert.equal(choosePage([page, other], '8'), other);
  assert.throws(() => choosePage([page, other], undefined), /FB_PAGE_ID/);
  assert.throws(() => choosePage([], undefined), /no Pages/);
  assert.throws(() => choosePage([{ ...page, tasks: ['ANALYZE'] }], undefined), /isn't allowed/);
});

async function connect(granted: string[], pageId?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'yt-fbauth-'));
  const facebook = { appId: '1', appSecret: 'hush', ...(pageId && { pageId }) };
  const tokenPath = join(dir, 'youtube.json');
  const config = {
    clientId: '',
    clientSecret: '',
    port: 1,
    queueDir: dir,
    topicsDir: dir,
    tokenPath,
    whisperModel: '',
    facebook,
  };
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('oauth/access_token')) {
      return Response.json({ access_token: 'long', expires_in: 5_000_000 });
    }
    if (url.includes('me/permissions')) {
      return Response.json({
        data: granted.map((permission) => ({ permission, status: 'granted' })),
      });
    }
    if (url.includes(`/${page.id}?`)) return Response.json({ ...page, tasks: undefined });
    // With a Page id set, act like the accounts where Facebook leaves the Page out.
    return Response.json({ data: pageId ? [] : [page] });
  });
  const lines: string[] = [];
  const done = connectFacebook(
    config,
    (line) => lines.push(line),
    async () => 'short',
  );
  return { config, lines, done };
}

test('saves the Page token and never prints a secret', async () => {
  const { config, lines, done } = await connect(PERMISSIONS);
  await done;
  const saved = JSON.parse(await readFile(loginPath(config), 'utf8')) as Record<string, unknown>;
  assert.equal(saved.pageToken, 'page');
  assert.equal(saved.userToken, 'long');
  assert.doesNotMatch(lines.join('\n'), /hush|short|long/);
});

test('finds the Page by its id when Facebook leaves it out of the list', async () => {
  const { config, done } = await connect(PERMISSIONS, page.id);
  await done;
  const saved = JSON.parse(await readFile(loginPath(config), 'utf8')) as Record<string, unknown>;
  assert.equal(saved.pageToken, 'page');
});

test('names the missing permission and saves nothing', async () => {
  const { config, done } = await connect(PERMISSIONS.slice(0, 2));
  await assert.rejects(done, /pages_manage_posts/);
  await assert.rejects(access(loginPath(config)));
});

test('only short upright videos are reels', () => {
  const base = { seconds: 80, width: 1080, height: 1920 };
  assert.equal(postKind(base), 'reel');
  assert.equal(postKind({ ...base, seconds: 90.5 }), 'video');
  assert.equal(postKind({ ...base, seconds: 2 }), 'video');
  assert.equal(postKind({ seconds: 80, width: 1920, height: 1080 }), 'video');
  assert.equal(postKind({ seconds: 80, width: 360, height: 640 }), 'video');
});

test('reads length and size from what ffmpeg prints', () => {
  const output = `  Duration: 00:05:00.00, start: 0.000000, bitrate: 900 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709), 1080x1920 [SAR 1:1 DAR 9:16], 30 fps`;
  assert.deepEqual(parseInfo(output), { seconds: 300, width: 1080, height: 1920 });
});

test('a post counts as live only when Facebook says so', () => {
  assert.equal(readStatus(undefined).status, 'unknown');
  const waiting = { video_status: 'ready', publishing_phase: { status: 'not_started' } };
  assert.equal(readStatus(waiting).status, 'processing');
  for (const status of ['complete', 'completed']) {
    const post = { video_status: 'ready', publishing_phase: { status } };
    assert.equal(readStatus(post).status, 'published');
  }
  assert.equal(readStatus({ video_status: 'ready' }).status, 'published');
  assert.equal(readStatus({ video_status: 'error' }).status, 'failed');
});
