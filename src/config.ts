import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from './errors.ts';

export type FacebookKeys = { appId: string; appSecret: string; pageId?: string };

export type Config = {
  clientId: string;
  clientSecret: string;
  port: number;
  queueDir: string;
  // Where the overnight run keeps its topic list and the finished videos.
  topicsDir: string;
  tokenPath: string;
  // The speech model for the subtitles command.
  whisperModel: string;
  // Only set when both Facebook keys are.
  facebook?: FacebookKeys;
};

type Env = Record<string, string | undefined>;

// Windows ignores file modes, so the token sits in the user's own profile, which other accounts can't open.
function defaultTokenPath(env: Env): string {
  return join(env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'yauto', 'youtube.json');
}

function facebookKeys(env: Env): FacebookKeys | undefined {
  const { FB_APP_ID: appId, FB_APP_SECRET: appSecret, FB_PAGE_ID: pageId } = env;
  if (!appId && !appSecret) return undefined;
  if (!appId || !appSecret) throw new AppError('Set both FB_APP_ID and FB_APP_SECRET, or neither.');
  if (!/^\d+$/.test(appId)) throw new AppError('FB_APP_ID must be a number.');
  if (pageId && !/^\d+$/.test(pageId)) throw new AppError('FB_PAGE_ID must be a number.');
  return { appId, appSecret, ...(pageId && { pageId }) };
}

export function loadConfig(env: Env = process.env): Config {
  const missing = ['YT_CLIENT_ID', 'YT_CLIENT_SECRET'].filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new AppError(
      `Missing ${missing.join(', ')}. Copy .env.example to .env and fill them in.`,
    );
  }

  const port = Number(env.PORT ?? '5317');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new AppError(`PORT must be a whole number between 1024 and 65535, got "${env.PORT}".`);
  }

  const facebook = facebookKeys(env);
  return {
    clientId: env.YT_CLIENT_ID!,
    clientSecret: env.YT_CLIENT_SECRET!,
    port,
    queueDir: env.QUEUE_DIR || 'queue',
    topicsDir: env.TOPICS_DIR || join('video', 'out'),
    tokenPath: env.TOKEN_PATH || defaultTokenPath(env),
    whisperModel: env.WHISPER_MODEL || join(homedir(), '.yauto', 'whisper.bin'),
    ...(facebook && { facebook }),
  };
}
