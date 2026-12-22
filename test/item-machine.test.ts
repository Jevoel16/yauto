import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InvalidTransitionError,
  MAX_ATTEMPTS,
  canUpload,
  transition,
} from '../src/queue/item-machine.ts';

test('queued starts uploading on attempt 1', () => {
  assert.deepEqual(transition({ status: 'queued' }, { type: 'START_UPLOAD' }), {
    status: 'uploading',
    attempts: 1,
  });
});

test('uploading becomes uploaded with the video id', () => {
  const next = transition(
    { status: 'uploading', attempts: 1 },
    { type: 'UPLOAD_OK', videoId: 'abc' },
  );
  assert.deepEqual(next, { status: 'uploaded', videoId: 'abc' });
});

test('uploading becomes failed with the error and attempt count', () => {
  const next = transition(
    { status: 'uploading', attempts: 2 },
    { type: 'UPLOAD_FAILED', error: 'boom' },
  );
  assert.deepEqual(next, { status: 'failed', attempts: 2, error: 'boom' });
});

test('an interrupted upload becomes failed', () => {
  const next = transition({ status: 'uploading', attempts: 1 }, { type: 'INTERRUPTED' });
  assert.equal(next.status, 'failed');
});

test('uploaded becomes cleaned once files are deleted', () => {
  const next = transition({ status: 'uploaded', videoId: 'abc' }, { type: 'FILES_DELETED' });
  assert.deepEqual(next, { status: 'cleaned', videoId: 'abc' });
});

test('failed retries and counts the attempt', () => {
  const next = transition({ status: 'failed', attempts: 1, error: 'x' }, { type: 'START_UPLOAD' });
  assert.deepEqual(next, { status: 'uploading', attempts: 2 });
});

test('failed resets to queued', () => {
  const next = transition(
    { status: 'failed', attempts: MAX_ATTEMPTS, error: 'x' },
    { type: 'RESET' },
  );
  assert.deepEqual(next, { status: 'queued' });
});

test('failed at the attempt limit cannot start again', () => {
  const state = { status: 'failed', attempts: MAX_ATTEMPTS, error: 'x' } as const;
  assert.throws(() => transition(state, { type: 'START_UPLOAD' }), InvalidTransitionError);
  assert.equal(canUpload(state), false);
});

test('rejects deleting files before the upload finished', () => {
  assert.throws(
    () => transition({ status: 'queued' }, { type: 'FILES_DELETED' }),
    InvalidTransitionError,
  );
  assert.throws(
    () => transition({ status: 'uploading', attempts: 1 }, { type: 'FILES_DELETED' }),
    InvalidTransitionError,
  );
});

test('cleaned is final', () => {
  assert.throws(
    () => transition({ status: 'cleaned', videoId: 'abc' }, { type: 'START_UPLOAD' }),
    InvalidTransitionError,
  );
});

test('canUpload is true only for queued and retryable failed items', () => {
  assert.equal(canUpload({ status: 'queued' }), true);
  assert.equal(canUpload({ status: 'failed', attempts: 1, error: 'x' }), true);
  assert.equal(canUpload({ status: 'uploading', attempts: 1 }), false);
  assert.equal(canUpload({ status: 'uploaded', videoId: 'a' }), false);
  assert.equal(canUpload({ status: 'cleaned', videoId: 'a' }), false);
});

const session = { url: 'https://upload.test/s1', meta: '1-1' };

test('a session is kept through failing, retrying and resetting', () => {
  const open = transition(
    { status: 'uploading', attempts: 3 },
    { type: 'SESSION_CHANGED', session },
  );
  assert.deepEqual(open, { status: 'uploading', attempts: 3, session });
  const failed = transition(open, { type: 'INTERRUPTED' });
  const queued = transition(failed, { type: 'RESET' });
  assert.deepEqual(queued, { status: 'queued', session });
  const again = transition(queued, { type: 'START_UPLOAD' });
  assert.deepEqual(again, { status: 'uploading', attempts: 1, session });
  assert.deepEqual(transition(again, { type: 'SESSION_CHANGED', session: null }), {
    status: 'uploading',
    attempts: 1,
  });
});

test('a postponed upload gives its attempt back', () => {
  const next = transition({ status: 'uploading', attempts: 1 }, { type: 'POSTPONED', error: 'x' });
  assert.deepEqual(next, { status: 'failed', attempts: 0, error: 'x' });
  assert.equal(canUpload(next), true);
});

test('only an upload in progress can have its session changed', () => {
  assert.throws(
    () => transition({ status: 'queued' }, { type: 'SESSION_CHANGED', session }),
    InvalidTransitionError,
  );
});

test('an uploaded video remembers its thumbnail, and fails for good if YouTube rejects it', () => {
  const uploaded = transition({ status: 'uploaded', videoId: 'a' }, { type: 'THUMBNAIL_SET' });
  assert.deepEqual(uploaded, { status: 'uploaded', videoId: 'a', thumbnailSet: true });
  const failed = transition(uploaded, { type: 'PROCESSING_FAILED', error: 'x' });
  assert.deepEqual(failed, { status: 'failed', attempts: MAX_ATTEMPTS, error: 'x' });
});
