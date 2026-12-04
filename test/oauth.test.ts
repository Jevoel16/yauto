import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SCOPES, buildAuthUrl, createPkce } from '../src/auth/oauth.ts';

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
