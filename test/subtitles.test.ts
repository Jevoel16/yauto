import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../src/config.ts';
import { fingerprint, loadState, saveState } from '../src/queue/queue.ts';
import { readSubtitles } from '../src/queue/subtitles.ts';
import { makeSubtitles } from '../src/services/make-subtitles.ts';
import { uploadNext } from '../src/services/upload-next.ts';
import { buildWhisperArgs, numberFromOne, transcribe } from '../src/subtitles/transcribe.ts';

afterEach(() => mock.restoreAll());

const SRT = '1\n00:00:00,000 --> 00:00:02,000\nKumusta\n';
const quiet = () => {};

async function setup(files: Record<string, string>): Promise<Config> {
  const dir = await mkdtemp(join(tmpdir(), 'yt-subs-'));
  const queueDir = join(dir, 'queue');
  const tokenPath = join(dir, 'token.json');
  await mkdir(queueDir);
  const token = { accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 };
  await writeFile(tokenPath, JSON.stringify(token));
  for (const [name, body] of Object.entries(files)) await writeFile(join(queueDir, name), body);
  return {
    clientId: 'i',
    clientSecret: 's',
    port: 1,
    queueDir,
    topicsDir: queueDir,
    tokenPath,
    whisperModel: 'm.bin',
  };
}

function fakeYouTube(captions: () => Response) {
  const sent: string[] = [];
  mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/captions')) {
      sent.push(String(init?.body));
      return captions();
    }
    if (url.includes('uploadType=resumable')) {
      return new Response(null, { headers: { location: 'https://upload.test/s1' } });
    }
    if (url === 'https://upload.test/s1') return Response.json({ id: 'vid1' });
    return Response.json({ items: [{ status: { uploadStatus: 'processed' } }] });
  });
  return sent;
}

const META = JSON.stringify({ title: 'A', language: 'fil' });

test('subtitles go up with the video, in its language, and are deleted with it', async () => {
  const config = await setup({ 'a.mp4': 'v', 'a.json': META, 'a.srt': SRT });
  const sent = fakeYouTube(() => Response.json({}));
  await uploadNext(config, quiet);
  assert.match(sent[0]!, /"videoId":"vid1","language":"fil"/);
  assert.ok(sent[0]!.includes(SRT));
  await uploadNext(config, quiet);
  assert.equal(sent.length, 1);
  assert.deepEqual(await readdir(config.queueDir), ['state.json']);
});

test('refused subtitles never fail the upload, and the file is kept', async () => {
  const config = await setup({ 'a.mp4': 'v', 'a.json': META, 'a.srt': SRT });
  const sent = fakeYouTube(() => Response.json({ error: { message: 'scope' } }, { status: 403 }));
  const lines: string[] = [];
  await uploadNext(config, (line) => lines.push(line));
  assert.equal((await loadState(config.queueDir))['a.mp4']?.status, 'uploaded');
  assert.ok(lines.some((line) => line.includes('run auth again')));
  await uploadNext(config, quiet);
  assert.equal(sent.length, 2);
  assert.deepEqual((await readdir(config.queueDir)).sort(), ['a.srt', 'state.json']);
});

test('subtitles YouTube already has count as added', async () => {
  const config = await setup({ 'a.mp4': 'v', 'a.json': META, 'a.srt': SRT });
  const file = await fingerprint(join(config.queueDir, 'a.mp4'));
  await saveState(config.queueDir, { 'a.mp4': { status: 'uploaded', videoId: 'v', file } });
  fakeYouTube(() => Response.json({}, { status: 409 }));
  await uploadNext(config, quiet);
  assert.deepEqual(await readdir(config.queueDir), ['state.json']);
});

test('writes missing subtitles only, in the video’s language', async () => {
  const config = await setup({
    'a.mp4': 'v',
    'a.json': META,
    'b.mp4': 'v',
    'b.json': JSON.stringify({ title: 'B' }),
    'b.srt': SRT,
    'c.mp4': 'v',
  });
  const heard: string[] = [];
  const listen: typeof transcribe = async (_video, output, _model, language) => {
    heard.push(language);
    await writeFile(output, SRT);
  };
  await makeSubtitles(config, undefined, quiet, listen);
  assert.deepEqual(heard, ['fil']);
  assert.equal(await readFile(join(config.queueDir, 'a.srt'), 'utf8'), SRT);
  await assert.rejects(makeSubtitles(config, 'nope.mp4', quiet, listen), /no nope\.mp4/);
});

test('a file that is not subtitles is refused', async () => {
  const config = await setup({ 'a.mp4': 'v', 'a.srt': 'hello' });
  await assert.rejects(readSubtitles(join(config.queueDir, 'a.mp4')), /isn't a valid/);
  assert.equal(await readSubtitles(join(config.queueDir, 'b.mp4')), null);
});

test('subtitles are numbered from 1, and numbers that are spoken stay', () => {
  const cue = (n: number, text: string) => `${n}\n00:00:00,000 --> 00:00:02,000\n${text}\n`;
  assert.equal(numberFromOne(`${cue(0, '7')}\n${cue(1, 'b')}`), `${cue(1, '7')}\n${cue(2, 'b')}`);
});

test('Filipino is called tl by Whisper, and a missing model is explained', async () => {
  assert.ok(buildWhisperArgs('v', 'm.bin', 'o.srt', 'fil').some((a) => a.includes('language=tl:')));
  await assert.rejects(transcribe('v', 'o', join(tmpdir(), 'none.bin'), 'en'), /docs\/subtitles/);
});
