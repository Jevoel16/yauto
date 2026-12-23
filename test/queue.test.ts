import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, open, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findReady,
  followRenames,
  listItems,
  loadState,
  saveState,
  stateOf,
  type QueueState,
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
  await writeFile(
    join(dir, '4.json'),
    JSON.stringify({ title: 'Old', publishAt: '2020-01-01T00:00Z' }),
  );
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

test('followRenames keeps each state with its video, even when two swap names', () => {
  const item = (name: string, file: string) => ({ name, file, videoPath: name, metaPath: null });
  const state: QueueState = {
    '1.mp4': { status: 'uploaded', videoId: 'a', file: '1-1' },
    '2.mp4': { status: 'failed', attempts: 2, error: 'x', file: '2-2' },
    'gone.mp4': { status: 'cleaned', videoId: 'c', file: '3-3' },
  };
  const swapped = followRenames([item('1.mp4', '2-2'), item('2.mp4', '1-1')], state);
  assert.deepEqual(swapped, {
    '1.mp4': state['2.mp4'],
    '2.mp4': state['1.mp4'],
    'gone.mp4': state['gone.mp4'],
  });
  assert.deepEqual(followRenames([item('1.mp4', '1-1'), item('new.mp4', '4-4')], state), state);
});

test('state round-trips and starts empty', async () => {
  const dir = await makeQueue([]);
  assert.deepEqual(await loadState(dir), {});
  await saveState(dir, { 'a.mp4': { status: 'queued' } });
  assert.deepEqual(await loadState(dir), { 'a.mp4': { status: 'queued' } });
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

test('a video called state.mp4 is set aside instead of using state.json as its metadata', async () => {
  const dir = await makeQueue(['state.mp4']);
  await saveState(dir, {});
  const { ready, problems } = await findReady(await listItems(dir), {});
  assert.equal(ready.length, 0);
  assert.match(problems.get('state.mp4') ?? '', /another name/);
});

test('a broken state file is never treated as empty', async () => {
  const dir = await makeQueue(['state.json']);
  await assert.rejects(loadState(dir), /Don't delete it/);
});
