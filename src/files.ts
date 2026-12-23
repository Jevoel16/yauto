import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

// Writes a new file to disk, then swaps it in, so a crash or power cut leaves the old one or the new one.
export async function replaceFile(path: string, text: string, mode?: number): Promise<void> {
  // Its own name each time, because the dashboard and the daily task can save the token at the same moment.
  const next = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(next, text, { flush: true, ...(mode !== undefined && { mode }) });
    await swapIn(next, path);
  } catch (error) {
    await rm(next, { force: true });
    throw error;
  }
}

async function swapIn(next: string, path: string): Promise<void> {
  // Windows refuses to replace a file while another program is reading it, so try for a second.
  for (let tries = 1; ; tries++) {
    try {
      return await rename(next, path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code) || tries === 20) throw error;
      await sleep(50);
    }
  }
}
