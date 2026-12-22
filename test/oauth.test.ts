import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SCOPES,
  buildAuthUrl,
  createPkce,
  getAccessToken,
  runAuthFlow,
} from '../src/auth/oauth.ts';

test('the PKCE challenge is the SHA-256 of the verifier', () => {
  const { verifier, challenge } = createPkce();
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'));
});

test('the auth URL asks for offline access with PKCE', () => {
  const url = new URL(
    buildAuthUrl({
      clientId: 'id',
      redirectUri: 'http://127.0.0.1:5317',
      challenge: 'c',
      state: 's',
    }),
  );
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), SCOPES.join(' '));
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:5317');
});

afterEach(() => mock.restoreAll());

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// Starts a sign-in and returns a way to answer it the way a browser would.
async function signIn(tokenReply: () => Promise<Response>) {
  const dir = await mkdtemp(join(tmpdir(), 'yt-auth-'));
  const port = await freePort();
  const config = {
    clientId: 'id',
    clientSecret: 's',
    port,
    queueDir: dir,
    tokenPath: join(dir, 'token.json'),
  };
  const realFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', tokenReply);

  let authUrl = '';
  const result = runAuthFlow(config, (line) => {
    if (line.startsWith('https://')) authUrl = line;
  }).then(
    () => 'signed in',
    (error: Error) => error.message,
  );
  const answer = async (query: Record<string, string>) =>
    (await realFetch(`http://127.0.0.1:${port}/?${new URLSearchParams(query)}`)).status;
  return { config, dir, result, answer, state: new URL(authUrl).searchParams.get('state')! };
}

const tokenReply = async () =>
  Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });

test('sign-in ignores callbacks without our state, then saves the token', async () => {
  const { config, dir, result, answer, state } = await signIn(tokenReply);
  assert.equal(await answer({ error: 'access_denied' }), 400);
  assert.equal(await answer({ code: 'c', state: 'wrong' }), 400);
  assert.equal(await answer({ code: 'c', state }), 200);
  assert.equal(await result, 'signed in');
  assert.deepEqual(await readdir(dir), ['token.json']);
  assert.match(await readFile(config.tokenPath, 'utf8'), /"refreshToken":"r"/);
  assert.equal(await getAccessToken(config), 'a');
});

test('sign-in stops when Google says it was cancelled', async () => {
  const { result, answer, state } = await signIn(tokenReply);
  assert.equal(await answer({ error: 'access_denied', state }), 400);
  assert.match(await result, /cancelled/);
});

test('being offline gives a message, not a bug report', async () => {
  const { result, answer, state } = await signIn(async () => {
    throw new TypeError('fetch failed');
  });
  await answer({ code: 'c', state });
  assert.match(await result, /Couldn't reach oauth2\.googleapis\.com/);
});
