import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deleteItemFiles, listItems, loadState, pickNext, saveState } from '../src/queue/queue.ts';

async function makeQueue(files: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'yt-queue-'));
  await Promise.all(files.map((file) => writeFile(join(dir, file), '')));
  return dir;
}

test('lists videos in natural file name order and pairs metadata', async () => {
  const dir = await makeQueue(['10-b.mp4', '2-a.mp4', '2-a.json', 'notes.txt', 'thumb.png']);
  const items = await listItems(dir);
  assert.deepEqual(
    items.map((i) => [i.name, i.metaPath !== null]),
    [
      ['2-a.mp4', true],
      ['10-b.mp4', false],
    ],
  );
});

test('pickNext skips items without metadata and finished or exhausted items', async () => {
  const dir = await makeQueue(['1.mp4', '1.json', '2.mp4', '3.mp4', '3.json', '4.mp4', '4.json']);
  const items = await listItems(dir);
  const next = pickNext(items, {
    '1.mp4': { status: 'cleaned', videoId: 'a' },
    '3.mp4': { status: 'failed', attempts: 3, error: 'x' },
  });
  assert.equal(next?.name, '4.mp4');
});

test('pickNext returns null for an empty queue', () => {
  assert.equal(pickNext([], {}), null);
});

test('state round-trips and starts empty', async () => {
  const dir = await makeQueue([]);
  assert.deepEqual(await loadState(dir), {});
  await saveState(dir, { 'a.mp4': { status: 'queued' } });
  assert.deepEqual(await loadState(dir), { 'a.mp4': { status: 'queued' } });
});

test('deleteItemFiles removes the video, metadata and thumbnail only', async () => {
  const dir = await makeQueue(['a.mp4', 'a.json', 'a.png', 'b.mp4']);
  const [item] = await listItems(dir);
  await deleteItemFiles(item!, join(dir, 'a.png'));
  assert.deepEqual(await readdir(dir), ['b.mp4']);
});
