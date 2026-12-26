import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InvalidPostTransitionError,
  canPost,
  postTransition,
  type PostEvent,
  type PostState,
} from '../src/queue/post-machine.ts';

const error = 'x';
const allowed: [PostState, PostEvent, PostState][] = [
  [{ status: 'waiting' }, { type: 'START' }, { status: 'sending', attempts: 1 }],
  [{ status: 'failed', attempts: 1, error }, { type: 'START' }, { status: 'sending', attempts: 2 }],
  [{ status: 'failed', attempts: 3, error }, { type: 'RESET' }, { status: 'waiting' }],
  [
    { status: 'sending', attempts: 1 },
    { type: 'PUBLISH', videoId: 'v' },
    { status: 'publishing', attempts: 1, videoId: 'v' },
  ],
  [
    { status: 'sending', attempts: 2 },
    { type: 'FAILED', error },
    { status: 'failed', attempts: 2, error },
  ],
  [
    { status: 'sending', attempts: 1 },
    { type: 'POSTPONED', error },
    { status: 'failed', attempts: 0, error },
  ],
  [
    { status: 'publishing', attempts: 1 },
    { type: 'ACCEPTED', videoId: 'v' },
    { status: 'processing', videoId: 'v' },
  ],
  [
    { status: 'publishing', attempts: 1 },
    { type: 'FAILED', error },
    { status: 'failed', attempts: 1, error },
  ],
  [
    { status: 'publishing', attempts: 1 },
    { type: 'POSTPONED', error },
    { status: 'failed', attempts: 0, error },
  ],
  [
    { status: 'publishing', attempts: 1, videoId: 'v' },
    { type: 'NO_ANSWER' },
    { status: 'unsure', videoId: 'v' },
  ],
  [{ status: 'unsure', videoId: 'v' }, { type: 'CONFIRMED' }, { status: 'posted', videoId: 'v' }],
  [{ status: 'unsure' }, { type: 'RESET' }, { status: 'waiting' }],
  [{ status: 'waiting' }, { type: 'REMOVE' }, { status: 'removed' }],
  [{ status: 'failed', attempts: 1, error }, { type: 'REMOVE' }, { status: 'removed' }],
  [{ status: 'processing', videoId: 'v' }, { type: 'REMOVE' }, { status: 'removed' }],
  [{ status: 'posted', videoId: 'v' }, { type: 'REMOVE' }, { status: 'removed' }],
  [{ status: 'unsure', videoId: 'v' }, { type: 'REMOVE' }, { status: 'removed' }],
  [{ status: 'removed' }, { type: 'RESET' }, { status: 'waiting' }],
  [
    { status: 'processing', videoId: 'v' },
    { type: 'CONFIRMED' },
    { status: 'posted', videoId: 'v' },
  ],
  [
    { status: 'processing', videoId: 'v' },
    { type: 'PROCESSING_FAILED', error },
    { status: 'failed', attempts: 3, error },
  ],
];

test('every allowed Facebook transition', () => {
  for (const [from, event, to] of allowed) assert.deepEqual(postTransition(from, event), to);
});

test('a post that may be live is never sent again on its own', () => {
  const states: PostState[] = [
    { status: 'posted', videoId: 'v' },
    { status: 'processing', videoId: 'v' },
    { status: 'unsure' },
    { status: 'failed', attempts: 3, error },
  ];
  for (const state of states) {
    assert.equal(canPost(state), false);
    assert.throws(() => postTransition(state, { type: 'START' }), InvalidPostTransitionError);
  }
  assert.throws(() => postTransition({ status: 'unsure' }, { type: 'CONFIRMED' }));
});

test('a post that is on its way, or live under an unknown id, cannot be removed', () => {
  const states: PostState[] = [
    { status: 'sending', attempts: 1 },
    { status: 'publishing', attempts: 1, videoId: 'v' },
    { status: 'unsure' },
    { status: 'removed' },
  ];
  for (const state of states) {
    assert.throws(() => postTransition(state, { type: 'REMOVE' }), InvalidPostTransitionError);
  }
});
