import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from './errors.ts';

export type Config = {
  clientId: string;
  clientSecret: string;
  port: number;
  queueDir: string;
  tokenPath: string;
};

type Env = Record<string, string | undefined>;

// Windows ignores file modes, so the token sits in the user's own profile, which other accounts can't open.
function defaultTokenPath(env: Env): string {
  return join(env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'yauto', 'youtube.json');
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

  return {
    clientId: env.YT_CLIENT_ID!,
    clientSecret: env.YT_CLIENT_SECRET!,
    port,
    queueDir: env.QUEUE_DIR || 'queue',
    tokenPath: env.TOKEN_PATH || defaultTokenPath(env),
  };
}
