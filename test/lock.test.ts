import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConflictError } from '../src/errors.ts';
import { withQueueLock } from '../src/queue/lock.ts';

const makeDir = () => mkdtemp(join(tmpdir(), 'yt-lock-'));

test('the lock is free again after the task ends or throws', async () => {
  const dir = await makeDir();
  assert.equal(await withQueueLock(dir, async () => 1), 1);
  await assert.rejects(
    withQueueLock(dir, async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(await withQueueLock(dir, async () => 2), 2);
});

test('two queue folders lock separately', async () => {
  const [a, b] = [await makeDir(), await makeDir()];
  assert.equal(await withQueueLock(a, () => withQueueLock(b, async () => 'both')), 'both');
});

test('another process is locked out until the holder dies', async () => {
  const dir = await makeDir();
  const lockUrl = new URL('../src/queue/lock.ts', import.meta.url).href;
  const script = `
    const { withQueueLock } = await import(${JSON.stringify(lockUrl)});
    await withQueueLock(${JSON.stringify(dir)}, () => {
      console.log('locked');
      return new Promise((resolve) => setTimeout(resolve, 30_000));
    });`;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', script]);
  await once(holder.stdout, 'data');

  await assert.rejects(
    withQueueLock(dir, async () => {}),
    ConflictError,
  );

  // Killed without any clean-up, like a crash.
  holder.kill('SIGKILL');
  await once(holder, 'exit');
  assert.equal(await withQueueLock(dir, async () => 'free'), 'free');
});
