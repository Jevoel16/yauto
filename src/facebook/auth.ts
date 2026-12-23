import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import type { Config, FacebookKeys } from '../config.ts';
import { AppError } from '../errors.ts';
import { replaceFile } from '../files.ts';
import { request } from '../http.ts';
import { GRAPH_URL, graph, graphError } from './graph.ts';

export const PERMISSIONS = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];

export type FacebookLogin = {
  pageId: string;
  pageName: string;
  pageToken: string;
  // Only needed to send videos that are too long for a reel.
  userToken: string;
  userExpiresAt: number | null;
};

type Page = { id: string; name: string; access_token?: string; tasks?: string[] };

// Next to the YouTube token, outside the project.
export const loginPath = (config: Config) => join(dirname(config.tokenPath), 'facebook.json');

export function requireKeys(config: Config): FacebookKeys {
  if (!config.facebook) {
    throw new AppError('Missing FB_APP_ID and FB_APP_SECRET. See docs/facebook.md.');
  }
  return config.facebook;
}

export function choosePage(pages: Page[], wanted: string | undefined): Page {
  const list = pages.map((page) => `${page.name} (${page.id})`).join(', ');
  if (pages.length === 0) {
    throw new AppError(
      'Facebook listed no Pages for that token. Set FB_PAGE_ID to your Page ID and run facebook-auth again.',
    );
  }
  const page = wanted === undefined ? pages[0]! : pages.find((p) => p.id === wanted);
  if (!page) throw new AppError(`FB_PAGE_ID isn't one of your Pages: ${list}.`);
  if (wanted === undefined && pages.length > 1) {
    throw new AppError(`You have several Pages: ${list}. Set FB_PAGE_ID to the one to post to.`);
  }
  if (!page.access_token || (page.tasks && !page.tasks.includes('CREATE_CONTENT'))) {
    throw new AppError(`Your account isn't allowed to post on ${page.name}.`);
  }
  return page;
}

// Facebook can leave a Page out of the list, but still hand it over when asked by id.
async function withWantedPage(
  pages: Page[],
  wanted: string | undefined,
  token: string,
): Promise<Page[]> {
  if (wanted === undefined || pages.some((page) => page.id === wanted)) return pages;
  const url = `${GRAPH_URL}/${wanted}?fields=id,name,access_token`;
  return [...pages, await graph<Page>('Opening your Page', url, token)];
}

async function extendToken(keys: FacebookKeys, shortToken: string) {
  const params = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: keys.appId,
    client_secret: keys.appSecret,
    fb_exchange_token: shortToken,
  });
  const res = await request(`${GRAPH_URL}/oauth/access_token?${params}`, { redirect: 'error' });
  if (!res.ok) throw await graphError(res, 'Checking the token');
  return (await res.json()) as { access_token: string; expires_in?: number };
}

// Reads the token without showing it, so it isn't left in the terminal's history.
export async function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const reader = createInterface({ input: process.stdin, output: silent, terminal: true });
  reader.on('SIGINT', () => process.exit(130));
  try {
    return (await reader.question('')).trim();
  } finally {
    reader.close();
    process.stdout.write('\n');
  }
}

export async function connectFacebook(
  config: Config,
  log: (line: string) => void,
  ask: (question: string) => Promise<string> = askHidden,
): Promise<void> {
  const keys = requireKeys(config);
  log('Open https://developers.facebook.com/tools/explorer and pick your app.');
  log(`Get a user access token with: ${PERMISSIONS.join(', ')}.`);
  const pasted = await ask('Paste the token here (it stays hidden), then press Enter: ');
  if (!pasted) throw new AppError('No token was pasted. Run facebook-auth again.');

  const long = await extendToken(keys, pasted);
  const token = long.access_token;
  const granted = await graph<{ data: { permission: string; status: string }[] }>(
    'Checking the permissions',
    `${GRAPH_URL}/me/permissions`,
    token,
  );
  const missing = PERMISSIONS.filter(
    (name) => !granted.data.some((p) => p.permission === name && p.status === 'granted'),
  );
  if (missing.length > 0) {
    throw new AppError(`The token is missing: ${missing.join(', ')}. Add them and get a new one.`);
  }
  const pages = await graph<{ data: Page[] }>(
    'Listing your Pages',
    `${GRAPH_URL}/me/accounts?fields=id,name,access_token,tasks&limit=100`,
    token,
  );
  const page = choosePage(await withWantedPage(pages.data, keys.pageId, token), keys.pageId);
  const login: FacebookLogin = {
    pageId: page.id,
    pageName: page.name,
    pageToken: page.access_token!,
    userToken: token,
    userExpiresAt: long.expires_in ? Date.now() + long.expires_in * 1000 : null,
  };
  const path = loginPath(config);
  await mkdir(dirname(path), { recursive: true });
  await replaceFile(path, JSON.stringify(login), 0o600);
  log(`Connected to ${page.name}. Saved your sign-in to ${path}.`);
}

// Null when Facebook was never connected.
export async function loadLogin(config: Config): Promise<FacebookLogin | null> {
  const path = loginPath(config);
  try {
    return JSON.parse(await readFile(path, 'utf8')) as FacebookLogin;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new AppError(`Couldn't read ${path}. Run facebook-auth again.`);
  }
}
