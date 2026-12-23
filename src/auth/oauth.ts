import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Config } from '../config.ts';
import { AppError, RetryableError, TryLaterError } from '../errors.ts';
import { replaceFile } from '../files.ts';
import { request } from '../http.ts';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  // The narrowest scope YouTube accepts for adding subtitles.
  'https://www.googleapis.com/auth/youtube.force-ssl',
];
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

export type StoredToken = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
};

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
}): string {
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    code_challenge: params.challenge,
    code_challenge_method: 'S256',
    state: params.state,
    // offline + consent makes Google return a refresh token every time.
    access_type: 'offline',
    prompt: 'consent',
  }).toString();
  return url.toString();
}

function waitForCode(port: number, expectedState: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      // Null for a path like "//", which any website can send here.
      const query = URL.parse(req.url ?? '/', `http://127.0.0.1:${port}`)?.searchParams;
      const code = query?.get('code');
      const state = query?.get('state');
      const denied = query?.get('error');
      if (!code && !denied) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      // Any website can send a request here. Only Google's answer carries our state, so keep waiting for it.
      if (state !== expectedState) {
        res.writeHead(400).end('This sign-in link is not the current one.');
        return;
      }
      clearTimeout(timer);
      server.close();
      if (code) {
        res.end('Signed in. You can close this tab.');
        resolve(code);
      } else {
        res.writeHead(400).end('Sign-in failed. Go back to the terminal.');
        reject(new AppError('Google sign-in was cancelled. Run auth again.'));
      }
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new AppError('Sign-in timed out after 5 minutes. Run auth again.'));
    }, LOGIN_TIMEOUT_MS);
    server.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        new AppError(
          error.code === 'EADDRINUSE'
            ? `Port ${port} is in use. Close what is using it or change PORT in .env.`
            : `Couldn't start the sign-in server: ${error.message}`,
        ),
      );
    });
    server.listen(port, '127.0.0.1');
  });
}

async function requestToken(body: Record<string, string>): Promise<TokenResponse> {
  const res = await request(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  if (!res.ok) {
    const details = (await res.json().catch(() => ({}))) as { error?: string };
    if (details.error === 'invalid_grant') {
      throw new TryLaterError('Your YouTube sign-in expired or was revoked. Run auth again.');
    }
    const message = `Google rejected the token request (${res.status} ${details.error ?? ''}).`;
    throw res.status >= 500 || res.status === 429
      ? new RetryableError(message)
      : new AppError(message);
  }
  return (await res.json()) as TokenResponse;
}

async function saveToken(path: string, token: StoredToken): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await replaceFile(path, JSON.stringify(token), 0o600);
}

export async function runAuthFlow(config: Config, log: (line: string) => void): Promise<void> {
  const redirectUri = `http://127.0.0.1:${config.port}`;
  const { verifier, challenge } = createPkce();
  const state = randomBytes(16).toString('base64url');
  const codePromise = waitForCode(config.port, state);

  log('Open this link and sign in with the Google account that owns your channel:');
  log(buildAuthUrl({ clientId: config.clientId, redirectUri, challenge, state }));

  const code = await codePromise;
  const token = await requestToken({
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
  if (!token.refresh_token) throw new AppError('Google sent no refresh token. Run auth again.');

  await saveToken(config.tokenPath, {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: Date.now() + token.expires_in * 1000,
  });
  log(`Saved your sign-in to ${config.tokenPath}.`);
}

export async function getAccessToken(config: Config): Promise<string> {
  let stored: StoredToken;
  try {
    stored = JSON.parse(await readFile(config.tokenPath, 'utf8')) as StoredToken;
  } catch {
    throw new AppError('Not signed in yet. Run: npm run dev -- auth');
  }
  // Refresh a minute early so a token never expires mid-request.
  if (stored.expiresAt - 60_000 > Date.now()) return stored.accessToken;

  const fresh = await requestToken({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: stored.refreshToken,
    grant_type: 'refresh_token',
  });
  const next = {
    accessToken: fresh.access_token,
    refreshToken: fresh.refresh_token ?? stored.refreshToken,
    expiresAt: Date.now() + fresh.expires_in * 1000,
  };
  await saveToken(config.tokenPath, next);
  return next.accessToken;
}
