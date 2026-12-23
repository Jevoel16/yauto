import { createHash } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { createServer } from 'node:net';
import { AppError, ConflictError } from '../errors.ts';

async function lockName(queueDir: string): Promise<string> {
  await mkdir(queueDir, { recursive: true });
  const id = createHash('sha256')
    .update(await realpath(queueDir))
    .digest('hex')
    .slice(0, 32);
  // A named pipe on Windows, an abstract socket on Linux. Neither leaves a file behind.
  return process.platform === 'win32' ? `\\\\.\\pipe\\yauto-${id}` : `\0yauto-${id}`;
}

// Runs one task at a time per queue folder, across processes. The OS frees the lock if we crash.
export async function withQueueLock<T>(
  queueDir: string,
  task: () => Promise<T>,
  busy = 'An upload is already running. Try again when it finishes.',
): Promise<T> {
  const name = await lockName(queueDir);
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      reject(
        error.code === 'EADDRINUSE'
          ? new ConflictError(busy)
          : new AppError(`Couldn't lock the queue: ${error.message}`),
      ),
    );
    server.listen(name, resolve);
  });
  try {
    return await task();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
