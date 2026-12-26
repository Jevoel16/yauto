import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rename, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../src/config.ts';
import { loginPath } from '../src/facebook/auth.ts';
import { loadPosts } from '../src/queue/posts.ts';
import { fingerprint, saveState } from '../src/queue/queue.ts';
import {
  neededByFacebook,
  postNext,
  removeFromPage,
  removePost,
  retryPost,
  showPage,
} from '../src/services/post-next.ts';
import { uploadNext } from '../src/services/upload-next.ts';

afterEach(() => mock.restoreAll());

const REEL = { seconds: 60, width: 1080, height: 1920 };
const LONG = { ...REEL, seconds: 300 };
const read = (info: typeof REEL) => async () => info;
const quiet = () => {};

async function setup(meta: Record<string, unknown> = {}, connected = true): Promise<Config> {
  const dir = await mkdtemp(join(tmpdir(), 'yt-fb-'));
  const queueDir = join(dir, 'queue');
  const tokenPath = join(dir, 'token.json');
  await mkdir(queueDir);
  await writeFile(join(queueDir, 'a.mp4'), 'video');
  await writeFile(join(queueDir, 'a.json'), JSON.stringify({ title: 'A', ...meta }));
  await writeFile(
    tokenPath,
    JSON.stringify({ accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 }),
  );
  const facebook = { appId: '42', appSecret: 's' };
  const config = {
    clientId: 'i',
    clientSecret: 's',
    port: 5317,
    queueDir,
    topicsDir: queueDir,
    tokenPath,
    whisperModel: '',
    facebook,
  };
  const login = { pageId: '7', pageName: 'P', pageToken: 'page', userToken: 'user' };
  if (connected) {
    await writeFile(loginPath(config), JSON.stringify({ ...login, userExpiresAt: null }));
  }
  return config;
}

type Call = { url: string; auth: string | undefined; body: unknown };

function fakeFacebook(
  options: {
    publish?: () => Response;
    status?: unknown;
    captions?: boolean;
    start?: Response;
  } = {},
) {
  const calls: Call[] = [];
  mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body;
    const headers = init?.headers as Record<string, string> | undefined;
    calls.push({ url, auth: headers?.Authorization, body });
    if (url.includes('fields=status')) return Response.json({ status: options.status });
    if (url.endsWith('/captions')) return Response.json({ success: options.captions ?? true });
    if (url.includes('googleapis.com')) {
      return Response.json({ items: [{ status: { uploadStatus: 'processed' } }] });
    }
    if (url.startsWith('https://rupload.facebook.com/')) return Response.json({ success: true });
    if (url.startsWith('https://graph-video.')) {
      const phase = (body as FormData | URLSearchParams).get('upload_phase');
      // The file is 5 bytes: Facebook asks for 3, then the last 2.
      if (phase === 'start') {
        const session = { upload_session_id: 's1', video_id: 'v9' };
        return Response.json({ ...session, start_offset: '0', end_offset: '3' });
      }
      if (phase === 'transfer') {
        const first = (body as FormData).get('start_offset') === '0';
        return Response.json({ start_offset: first ? '3' : '5', end_offset: '5' });
      }
      return options.publish?.() ?? Response.json({ success: true });
    }
    if (url.endsWith('/7/video_reels')) {
      if (String(body).includes('upload_phase=start')) {
        return (
          options.start ??
          Response.json({
            video_id: 'v1',
            upload_url: 'https://rupload.facebook.com/video-upload/v1',
          })
        );
      }
      return options.publish?.() ?? Response.json({ success: true });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  return calls;
}

const postOfA = async (config: Config) => {
  const { name, ...post } = Object.values(await loadPosts(config.queueDir))[0]!;
  assert.equal(name, 'a.mp4');
  return post;
};
const live = { video_status: 'ready', publishing_phase: { status: 'complete' } };

test('posts a short upright video as a reel, then confirms it on the next run', async () => {
  const config = await setup({ description: 'D' });
  const calls = fakeFacebook({ status: live });
  await postNext(config, quiet, read(REEL));
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.auth === 'OAuth page' && !call.url.includes('page')));
  assert.match(String(calls[2]!.body), /description=A%0A%0AD/);
  assert.deepEqual(await postOfA(config), { status: 'processing', videoId: 'v1' });

  await postNext(config, quiet, read(REEL));
  assert.deepEqual(await postOfA(config), { status: 'posted', videoId: 'v1' });
  assert.equal(calls.length, 4);
});

test('posts a longer video in pieces, then publishes it', async () => {
  const config = await setup();
  const calls = fakeFacebook();
  await postNext(config, quiet, read(LONG));
  assert.ok(calls.every((call) => call.auth === 'OAuth page'));
  const forms = calls.map((call) => call.body as FormData | URLSearchParams);
  assert.deepEqual(
    forms.map((form) => form.get('upload_phase')),
    ['start', 'transfer', 'transfer', 'finish'],
  );
  const pieces = forms.slice(1, 3).map((form) => form.get('video_file_chunk') as unknown as Blob);
  assert.deepEqual(await Promise.all(pieces.map((piece) => piece.text())), ['vid', 'eo']);
  assert.equal(forms[3]!.get('title'), 'A');
  assert.deepEqual(await postOfA(config), { status: 'processing', videoId: 'v9' });
});

test('a lost publish answer is never sent again without a retry', async () => {
  for (const info of [REEL, LONG]) {
    const config = await setup();
    const publish = () => new Response('', { status: 502 });
    const calls = fakeFacebook({ publish, status: { video_status: 'upload_complete' } });
    await assert.rejects(postNext(config, quiet, read(info)));
    assert.equal((await postOfA(config)).status, 'unsure');
    const sent = calls.length;
    await postNext(config, quiet, read(info));
    assert.ok(calls.slice(sent).every((call) => call.url.includes('fields=status')));

    await retryPost(config, 'a.mp4', quiet);
    assert.equal((await postOfA(config)).status, 'waiting');
    mock.restoreAll();
  }
});

test('a lost answer is settled when Facebook turns out to have the reel', async () => {
  const config = await setup();
  fakeFacebook({ publish: () => new Response('', { status: 502 }), status: live });
  await assert.rejects(postNext(config, quiet, read(REEL)));
  await postNext(config, quiet, read(REEL));
  assert.deepEqual(await postOfA(config), { status: 'posted', videoId: 'v1' });
});

test('an expired sign-in does not use up an attempt, a refusal does', async () => {
  for (const [code, attempts] of [
    [190, 0],
    [1363128, 1],
  ] as const) {
    const config = await setup();
    const publish = () => Response.json({ error: { code, message: 'no' } }, { status: 400 });
    fakeFacebook({ publish });
    await assert.rejects(postNext(config, quiet, read(REEL)));
    const post = await postOfA(config);
    assert.ok(post.status === 'failed' && post.attempts === attempts);
    mock.restoreAll();
  }
});

test('the token is never sent to an upload address outside Facebook', async () => {
  const config = await setup();
  const start = Response.json({
    video_id: 'v1',
    upload_url: 'https://rupload.facebook.com.evil.test/',
  });
  const calls = fakeFacebook({ start });
  await assert.rejects(postNext(config, quiet, read(REEL)), /unexpected upload address/);
  assert.equal(calls.length, 1);
});

test('private, opted-out and scheduled videos stay off the Page', async () => {
  const later = new Date(Date.now() + 86_400_000).toISOString();
  for (const meta of [{ privacy: 'private' }, { facebook: false }, { publishAt: later }]) {
    const config = await setup(meta);
    const calls = fakeFacebook();
    await postNext(config, quiet, read(REEL));
    assert.equal(calls.length, 0);
    mock.restoreAll();
  }
});

test('a video whose publish time has passed goes out', async () => {
  const config = await setup({ publishAt: '2026-01-01T00:00:00Z' });
  fakeFacebook();
  await postNext(config, quiet, read(REEL));
  assert.equal((await postOfA(config)).status, 'processing');
});

test('a renamed video is not posted twice, and neither is one saved again', async () => {
  const config = await setup();
  const calls = fakeFacebook({ status: live });
  await postNext(config, quiet, read(REEL));
  const path = (name: string) => join(config.queueDir, name);
  await utimes(path('a.mp4'), new Date(0), new Date(0));
  await postNext(config, quiet, read(REEL));
  assert.equal(calls.length, 3);

  const renamed = await setup();
  await postNext(renamed, quiet, read(REEL));
  for (const ext of ['mp4', 'json']) {
    await rename(join(renamed.queueDir, `a.${ext}`), join(renamed.queueDir, `b.${ext}`));
  }
  await postNext(renamed, quiet, read(REEL));
  assert.equal(calls.length, 7);
});

test('YouTube clean-up keeps a video until Facebook has it', async () => {
  const config = await setup();
  const file = await fingerprint(join(config.queueDir, 'a.mp4'));
  await saveState(config.queueDir, { 'a.mp4': { status: 'uploaded', videoId: 'yt', file } });
  fakeFacebook({ status: live });

  await uploadNext(config, quiet);
  assert.ok((await readdir(config.queueDir)).includes('a.mp4'));
  await postNext(config, quiet, read(REEL));
  await uploadNext(config, quiet);
  assert.ok((await readdir(config.queueDir)).includes('a.mp4'));
  await postNext(config, quiet, read(REEL));
  await uploadNext(config, quiet);
  assert.ok(!(await readdir(config.queueDir)).includes('a.mp4'));
});

test('clean-up ignores Facebook when it is not connected or not wanted', async () => {
  const item = (config: Config) => ({
    name: 'a.mp4',
    videoPath: join(config.queueDir, 'a.mp4'),
    metaPath: join(config.queueDir, 'a.json'),
    file: '1-1',
  });
  const offline = await setup({}, false);
  assert.equal(await neededByFacebook(offline, item(offline)), null);
  const unwanted = await setup({ facebook: false });
  assert.equal(await neededByFacebook(unwanted, item(unwanted)), null);
});

test('subtitles are added once the post is live, and a refusal does not hold it back', async () => {
  const srt = '1\n00:00:00,000 --> 00:00:02,000\nHello\n';
  for (const ok of [true, false]) {
    const config = await setup({ language: 'fil' });
    await writeFile(join(config.queueDir, 'a.srt'), srt);
    const calls = fakeFacebook({ status: live, captions: ok });
    await postNext(config, quiet, read(REEL));
    assert.ok(!calls.some((call) => call.url.endsWith('/captions')));
    await postNext(config, quiet, read(REEL));
    const sent = calls.filter((call) => call.url.endsWith('/v1/captions'));
    assert.equal(sent.length, 1);
    assert.equal(
      ((sent[0]!.body as FormData).get('captions_file') as File).name,
      'subtitles.tl_PH.srt',
    );
    assert.equal((await postOfA(config)).status, 'posted');
    mock.restoreAll();
  }
});

test('two English videos are posted in one run, before any Taglish one', async () => {
  const config = await setup({ facebook: false });
  for (const name of ['1-sea', '1-sea-taglish', '2-moon']) {
    await writeFile(join(config.queueDir, `${name}.mp4`), `video ${name}`);
    await writeFile(join(config.queueDir, `${name}.json`), JSON.stringify({ title: name }));
  }
  fakeFacebook();
  await postNext(config, quiet, read(REEL));
  const posts = Object.values(await loadPosts(config.queueDir));
  assert.deepEqual(posts.map((post) => post.name).sort(), ['1-sea.mp4', '2-moon.mp4']);
});

test('removing a posted video deletes that one video, and it is never posted again', async () => {
  const config = await setup();
  fakeFacebook();
  await postNext(config, quiet, read(REEL));
  mock.restoreAll();
  const calls: { url: string; method: string | undefined }[] = [];
  mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method });
    return Response.json({ success: true });
  });
  await removePost(config, 'a.mp4', quiet);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.url, /\/v1$/);
  assert.equal(calls[0]!.method, 'DELETE');
  await postNext(config, quiet, read(REEL));
  assert.equal(calls.length, 1);
  assert.equal(Object.values(await loadPosts(config.queueDir))[0]!.status, 'removed');
});

test('a video Facebook refuses to delete keeps its state', async () => {
  const config = await setup();
  fakeFacebook();
  await postNext(config, quiet, read(REEL));
  mock.restoreAll();
  mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 200, message: 'no' } }, { status: 403 }),
  );
  await assert.rejects(removePost(config, 'a.mp4', quiet), /facebook-auth/);
  assert.equal(Object.values(await loadPosts(config.queueDir))[0]!.status, 'processing');
});

test('removing a waiting video asks Facebook nothing and keeps it off the Page', async () => {
  const config = await setup();
  const calls = fakeFacebook();
  await removePost(config, 'a.mp4', quiet);
  await postNext(config, quiet, read(REEL));
  assert.equal(calls.length, 0);
});

test('lists the videos on the Page, and only deletes an id that is there', async () => {
  const config = await setup();
  const deleted: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      deleted.push(String(url).split('/').at(-1)!);
      return Response.json({ success: true });
    }
    const reels = [{ id: '11', description: 'By hand\n\nmore', created_time: '2026-12-23T01:00' }];
    return Response.json({ data: String(url).includes('/video_reels') ? reels : [] });
  });
  const lines: string[] = [];
  await showPage(config, (line) => lines.push(line));
  assert.deepEqual(lines, ['11  2026-12-23  By hand']);
  await assert.rejects(removeFromPage(config, '12', quiet), /no video 12/);
  assert.deepEqual(deleted, []);
  await removeFromPage(config, '11', quiet);
  assert.deepEqual(deleted, ['11']);
});
