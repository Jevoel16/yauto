import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActionStatus, LoadStatus, actionTransition, loadTransition } from '../public/machines.js';
import { dayLabel, percent } from '../public/schedule.js';
import { parseTheme } from '../public/theme.js';

test('panel load: every allowed transition', () => {
  const loading = { status: LoadStatus.LOADING };
  assert.deepEqual(loadTransition(loading, { type: 'LOADED', data: { a: 1 }, empty: false }), {
    status: 'ready',
    data: { a: 1 },
  });
  assert.deepEqual(loadTransition(loading, { type: 'LOADED', data: {}, empty: true }), {
    status: 'empty',
  });
  assert.deepEqual(loadTransition(loading, { type: 'FAILED', error: 'x' }), {
    status: 'failed',
    error: 'x',
  });
  for (const status of [LoadStatus.READY, LoadStatus.EMPTY, LoadStatus.FAILED]) {
    assert.deepEqual(loadTransition({ status }, { type: 'RELOAD' }), { status: 'loading' });
  }
});

test('panel load: rejects RELOAD while loading', () => {
  assert.throws(() => loadTransition({ status: 'loading' }, { type: 'RELOAD' }), /RELOAD/);
});

test('action: every allowed transition', () => {
  for (const status of [ActionStatus.IDLE, ActionStatus.DONE, ActionStatus.FAILED]) {
    assert.deepEqual(actionTransition({ status }, { type: 'SEND', label: 'Go' }), {
      status: 'sending',
      label: 'Go',
    });
  }
  const sending = { status: ActionStatus.SENDING, label: 'Go' };
  assert.deepEqual(actionTransition(sending, { type: 'DONE', lines: ['ok'] }), {
    status: 'done',
    lines: ['ok'],
  });
  assert.deepEqual(actionTransition(sending, { type: 'FAILED', error: 'x' }), {
    status: 'failed',
    error: 'x',
  });
});

test('action: rejects a second SEND while one is running', () => {
  assert.throws(
    () => actionTransition({ status: 'sending', label: 'Go' }, { type: 'SEND', label: 'Again' }),
    /SEND/,
  );
});

test('dayLabel counts days from the next run', () => {
  const monday = new Date(2026, 11, 7);
  assert.equal(dayLabel(0, monday), 'Today');
  assert.equal(dayLabel(1, monday), 'Tomorrow');
  assert.equal(dayLabel(2, monday), 'Wed 9 Dec');
});

test('percent is clamped to 0..100', () => {
  assert.equal(percent(250, 1000), 25);
  assert.equal(percent(5000, 1000), 100);
  assert.equal(percent(3, 0), 100);
});

test('parseTheme falls back to system', () => {
  assert.equal(parseTheme('light'), 'light');
  assert.equal(parseTheme('dark'), 'dark');
  assert.equal(parseTheme(null), 'system');
  assert.equal(parseTheme('blue'), 'system');
});
