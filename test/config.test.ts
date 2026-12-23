import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { AppError } from '../src/errors.ts';

test('uses defaults for everything but the client keys', () => {
  assert.deepEqual(
    loadConfig({ YT_CLIENT_ID: 'id', YT_CLIENT_SECRET: 'secret', LOCALAPPDATA: 'appdata' }),
    {
      clientId: 'id',
      clientSecret: 'secret',
      port: 5317,
      queueDir: 'queue',
      topicsDir: join('video', 'out'),
      tokenPath: join('appdata', 'yauto', 'youtube.json'),
      whisperModel: join(homedir(), '.yauto', 'whisper.bin'),
    },
  );
});

test('fails fast when a client key is missing', () => {
  assert.throws(() => loadConfig({ YT_CLIENT_ID: 'id' }), /YT_CLIENT_SECRET/);
});

test('rejects a bad port', () => {
  assert.throws(
    () => loadConfig({ YT_CLIENT_ID: 'a', YT_CLIENT_SECRET: 'b', PORT: 'abc' }),
    AppError,
  );
});
