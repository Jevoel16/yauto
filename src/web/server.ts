import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from '../config.ts';
import { AppError, ConflictError } from '../errors.ts';
import { getProgress, getQueue, retryItem } from '../services/report.ts';
import { uploadNext } from '../services/upload-next.ts';

type Log = (line: string) => void;

// src/web and dist/web are both two folders below the project root.
const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));

// Only these files are served, so a request path can never reach outside public/.
const STATIC: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/machines.js': ['machines.js', 'text/javascript; charset=utf-8'],
  '/schedule.js': ['schedule.js', 'text/javascript; charset=utf-8'],
  '/trends.js': ['trends.js', 'text/javascript; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/theme-init.js': ['theme-init.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export type RequestInfo = {
  method: string;
  host: string | undefined;
  origin: string | undefined;
  contentType: string | undefined;
  path: string;
  // The browser's Sec-Fetch-Site header: where the request came from.
  site: string | undefined;
};

// Returns why a request is refused, or null when it may go ahead.
export function checkRequest(req: RequestInfo, port: number): string | null {
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  // A foreign Host means another site resolved its own name to this machine (DNS rebinding).
  if (!req.host || !allowedHosts.includes(req.host)) return 'Unknown host.';
  // Another site can't read our answers, but asking for them would still spend YouTube quota.
  const foreign = req.site !== undefined && !['same-origin', 'none'].includes(req.site);
  if (foreign && req.path.startsWith('/api/')) return 'Requests must come from the dashboard.';
  if (req.method === 'GET') return null;
  if (req.method !== 'POST') return 'Method not allowed.';
  // Other sites can POST to localhost, but the browser always tells us their origin.
  if (!req.origin || !allowedHosts.some((host) => req.origin === `http://${host}`)) {
    return 'Requests must come from the dashboard.';
  }
  if (!req.contentType?.startsWith('application/json')) return 'Send JSON.';
  return null;
}

class HttpError extends AppError {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readName(req: IncomingMessage): Promise<string> {
  const { name } = ((await readJson(req)) ?? {}) as { name?: unknown };
  if (typeof name !== 'string' || name === '') throw new HttpError(400, 'Send a video name.');
  return name;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new HttpError(413, 'Request is too large.');
  }
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new HttpError(400, 'Request body isn’t valid JSON.');
  }
}

export function createDashboard(config: Config, log: Log): Server {
  async function route(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const key = `${req.method} ${path}`;

    if (req.method === 'GET' && STATIC[path]) {
      const [file, type] = STATIC[path];
      // Read before the headers go out, so a missing file can still become an error response.
      const body = await readFile(join(PUBLIC_DIR, file));
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': type,
        'Cache-Control': 'no-cache',
      });
      res.end(body);
      return;
    }

    switch (key) {
      case 'GET /api/queue':
        return sendJson(res, 200, { entries: await getQueue(config) });
      case 'GET /api/progress':
        return sendJson(res, 200, await getProgress(config));
      case 'POST /api/upload': {
        const name = await readName(req);
        const lines: string[] = [];
        await uploadNext(
          config,
          (line) => {
            lines.push(line);
            log(line);
          },
          { expected: name },
        );
        return sendJson(res, 200, { lines });
      }
      case 'POST /api/retry': {
        const name = await readName(req);
        const lines: string[] = [];
        await retryItem(config, name, (line) => lines.push(line));
        return sendJson(res, 200, { lines });
      }
      default:
        throw new HttpError(404, 'Not found.');
    }
  }

  return createServer((req, res) => {
    // The same path is checked and routed, so "//x/api/progress" can't pass as something else.
    const path = URL.parse(req.url ?? '/', 'http://localhost')?.pathname;
    if (path === undefined) return sendJson(res, 400, { error: 'Bad path.' });
    const refused = checkRequest(
      {
        method: req.method ?? '',
        host: req.headers.host,
        origin: req.headers.origin,
        contentType: req.headers['content-type'],
        path,
        site: req.headers['sec-fetch-site']?.toString(),
      },
      req.socket.localPort ?? config.port,
    );
    if (refused) return sendJson(res, 403, { error: refused });

    // The one place request errors are turned into a response: { error: message }.
    route(req, res, path).catch((error: unknown) => {
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
      if (error instanceof ConflictError) return sendJson(res, 409, { error: error.message });
      if (error instanceof AppError) return sendJson(res, 400, { error: error.message });
      log(`Unexpected error: ${(error as Error).stack ?? String(error)}`);
      sendJson(res, 500, { error: 'Something went wrong. Check the terminal for details.' });
    });
  });
}

export function startDashboard(config: Config, log: Log): Promise<void> {
  const server = createDashboard(config, log);
  return new Promise((resolve, reject) => {
    server.on('error', (error: NodeJS.ErrnoException) => {
      reject(
        new AppError(
          error.code === 'EADDRINUSE'
            ? `Port ${config.port} is in use. Close what is using it or change PORT in .env.`
            : `Couldn't start the dashboard: ${error.message}`,
        ),
      );
    });
    server.listen(config.port, '127.0.0.1', () => {
      log(`Yauto dashboard: http://127.0.0.1:${config.port}  (Ctrl+C to stop)`);
      resolve();
    });
  });
}
