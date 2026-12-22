import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, open, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deleteItemFiles,
  findReady,
  listItems,
  loadState,
  saveState,
  stateOf,
} from '../src/queue/queue.ts';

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

test('findReady skips items without metadata, finished or exhausted ones, and sets bad metadata aside', async () => {
  const dir = await makeQueue(['1.mp4', '1.json', '2.mp4', '3.mp4', '3.json', '4.mp4', '5.mp4']);
  await writeFile(join(dir, '4.json'), JSON.stringify({ title: 'Old', publishAt: '2020-01-01' }));
  await writeFile(join(dir, '5.json'), JSON.stringify({ title: 'Good' }));
  const items = await listItems(dir);
  const file = (name: string) => items.find((i) => i.name === name)!.file;
  const { ready, problems } = await findReady(items, {
    '1.mp4': { status: 'cleaned', videoId: 'a', file: file('1.mp4') },
    '3.mp4': { status: 'failed', attempts: 3, error: 'x', file: file('3.mp4') },
  });
  assert.deepEqual(
    ready.map((i) => i.name),
    ['5.mp4'],
  );
  assert.deepEqual([...problems.keys()], ['4.mp4']);
  assert.match(problems.get('4.mp4') ?? '', /must be in the future/);
});

test('findReady returns nothing for an empty queue', async () => {
  assert.deepEqual(await findReady([], {}), { ready: [], problems: new Map() });
});

test('a new file under an old name starts as queued', async () => {
  const [item] = await listItems(await makeQueue(['a.mp4']));
  for (const status of ['uploaded', 'cleaned'] as const) {
    const old = { status, videoId: 'v' };
    assert.equal(stateOf({ 'a.mp4': { ...old, file: item!.file } }, item!).status, status);
    assert.equal(stateOf({ 'a.mp4': { ...old, file: '9-9' } }, item!).status, 'queued');
  }
  assert.equal(stateOf({ 'a.mp4': { status: 'cleaned', videoId: 'v' } }, item!).status, 'queued');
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

test('saving the state survives another program reading the file', async () => {
  const dir = await makeQueue([]);
  await saveState(dir, {});
  const reader = await open(join(dir, 'state.json'));
  const closed = new Promise((resolve) => setTimeout(resolve, 200)).then(() => reader.close());
  await saveState(dir, { 'a.mp4': { status: 'queued' } });
  await closed;
  assert.deepEqual(await loadState(dir), { 'a.mp4': { status: 'queued' } });
});
