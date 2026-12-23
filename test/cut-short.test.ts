import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cutShort } from '../src/services/cut-short.ts';
import { runFfmpeg } from '../src/shorts/cut.ts';

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'yt-cut-'));
  const queueDir = join(dir, 'queue');
  const config = {
    clientId: 'id',
    clientSecret: 's',
    port: 5317,
    queueDir,
    topicsDir: queueDir,
    tokenPath: '',
    whisperModel: '',
  };
  return { config, queueDir, source: join(dir, 'ep1.mp4') };
}

test('a finished cut lands in the queue under its final name', async () => {
  const { config, queueDir, source } = await setup();
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=2', source]);
  await cutShort(config, source, '0', '1', () => {});
  assert.deepEqual(await readdir(queueDir), ['ep1-short-0s.mp4']);
});

test('a failed cut leaves nothing in the queue', async () => {
  const { config, queueDir, source } = await setup();
  await writeFile(source, 'not a video');
  await assert.rejects(
    cutShort(config, source, '0', '1', () => {}),
    /ffmpeg failed/,
  );
  assert.deepEqual(await readdir(queueDir), []);
});

test('a cut past the end of the video is refused and leaves nothing behind', async () => {
  const { config, queueDir, source } = await setup();
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=2', source]);
  for (const [start, end] of [
    ['10', '15'],
    ['10', '11'],
    ['1', '15'],
  ] as const) {
    await assert.rejects(
      cutShort(config, source, start, end, () => {}),
      /ends too early/,
    );
  }
  assert.deepEqual(await readdir(queueDir), []);
});

test('a cut never overwrites a Short that is already queued', async () => {
  const { config, queueDir, source } = await setup();
  await writeFile(source, 'video');
  await mkdir(queueDir);
  const queued = join(queueDir, 'ep1-short-0s.mp4');
  await writeFile(queued, 'first cut');
  await assert.rejects(
    cutShort(config, source, '0', '1', () => {}),
    /already exists/,
  );
  assert.equal(await readFile(queued, 'utf8'), 'first cut');
});
