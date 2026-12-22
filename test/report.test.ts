import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeItem, toEntries, type QueueEntry } from '../src/services/report.ts';
import type { QueueItem } from '../src/queue/queue.ts';

const item = (name: string, withMeta = true): QueueItem => ({
  name,
  videoPath: `queue/${name}`,
  metaPath: withMeta ? `queue/${name}.json` : null,
});

test('toEntries gives upload slots in order, skipping items that will not upload', () => {
  const entries = toEntries([item('1.mp4'), item('2.mp4', false), item('3.mp4'), item('4.mp4')], {
    '3.mp4': { status: 'failed', attempts: 3, error: 'Bad' },
  });
  assert.deepEqual(
    entries.map((e) => e.slot),
    [0, null, null, 1],
  );
});

test('toEntries keeps a failed item with tries left in the schedule', () => {
  const [entry] = toEntries([item('1.mp4')], {
    '1.mp4': { status: 'failed', attempts: 1, error: 'Bad' },
  });
  assert.equal(entry?.slot, 0);
});

test('describeItem covers every status', () => {
  const entry = (state: QueueEntry['state'], hasMetadata = true): QueueEntry => ({
    name: 'a.mp4',
    hasMetadata,
    state,
    slot: null,
  });
  assert.equal(describeItem(entry({ status: 'queued' })), 'waiting');
  assert.equal(describeItem(entry({ status: 'queued' }, false)), 'needs a .json metadata file');
  assert.equal(
    describeItem(entry({ status: 'uploading', attempts: 1 })),
    'uploading now, or interrupted and retried on the next run',
  );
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
