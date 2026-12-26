import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeItem, toEntries, type QueueEntry } from '../src/services/report.ts';
import type { QueueItem, ReadyItem } from '../src/queue/queue.ts';

const item = (name: string, withMeta = true): QueueItem => ({
  name,
  videoPath: `queue/${name}`,
  metaPath: withMeta ? `queue/${name}.json` : null,
  file: '1-1',
});
const ready = (...names: string[]) => names.map((n) => item(n) as ReadyItem);

test('toEntries lists what will not upload, then the rest in release order with their day', () => {
  const entries = toEntries(
    ['1-taglish.mp4', '1.mp4', '2.mp4', '3.mp4', '4.mp4'].map((n) => item(n, n !== '2.mp4')),
    {},
    ready('1-taglish.mp4', '1.mp4', '4.mp4'),
    new Map([['3.mp4', 'Bad date.']]),
  );
  assert.deepEqual(
    entries.map((e) => [e.name, e.slot]),
    [
      ['2.mp4', null],
      ['3.mp4', null],
      ['1.mp4', 0],
      ['4.mp4', 0],
      ['1-taglish.mp4', 1],
    ],
  );
});

test('describeItem says what to fix in the metadata file', () => {
  const [entry] = toEntries([item('1.mp4')], {}, [], new Map([['1.mp4', 'Bad date.']]));
  assert.equal(describeItem(entry!), 'skipped until this is fixed: Bad date.');
});

test('describeItem covers every status', () => {
  const entry = (state: QueueEntry['state'], hasMetadata = true): QueueEntry => ({
    name: 'a.mp4',
    hasMetadata,
    state,
    problem: null,
    slot: null,
  });
  assert.equal(describeItem(entry({ status: 'queued' })), 'waiting');
  assert.equal(describeItem(entry({ status: 'queued' }, false)), 'needs a .json metadata file');
  assert.equal(
    describeItem(entry({ status: 'uploading', attempts: 1 })),
    'uploading now, or interrupted and retried on the next run',
  );
  assert.match(describeItem(entry({ status: 'uploading', attempts: 3 })), /retry a\.mp4/);
  assert.equal(
    describeItem(entry({ status: 'cleaned', videoId: 'v1' })),
    'uploaded as https://youtu.be/v1',
  );
  assert.equal(
    describeItem(entry({ status: 'failed', attempts: 1, error: 'Bad.' })),
    'failed 1x, retries next run: Bad.',
  );
  assert.match(
    describeItem(entry({ status: 'failed', attempts: 3, error: 'Bad.' })),
    /retry a\.mp4/,
  );
});

test('toEntries never exposes the upload session', () => {
  const session = { url: 'https://upload.test/secret', meta: '1-1' };
  const state = { status: 'failed', attempts: 1, error: 'x', session, file: '1-1' } as const;
  const entries = toEntries([item('1.mp4')], { '1.mp4': state }, ready('1.mp4'), new Map());
  assert.deepEqual(entries[0]?.state, { status: 'failed', attempts: 1, error: 'x' });
});
