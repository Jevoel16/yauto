import { readdir, readFile, rename, rm, writeFile, mkdir } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { AppError } from '../errors.ts';
import { canUpload, type ItemState } from './item-machine.ts';
import { parseMetadata, type VideoMetadata } from './metadata.ts';

export type QueueItem = {
  name: string;
  videoPath: string;
  metaPath: string | null;
};

export type ReadyItem = QueueItem & { metaPath: string };

export type QueueState = Record<string, ItemState>;

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi']);
const STATE_FILE = 'state.json';

export async function listItems(queueDir: string): Promise<QueueItem[]> {
  await mkdir(queueDir, { recursive: true });
  const files = await readdir(queueDir);
  const names = new Set(files);

  return files
    .filter((file) => VIDEO_EXTENSIONS.has(parse(file).ext.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((file) => {
      const metaFile = `${parse(file).name}.json`;
      return {
        name: file,
        videoPath: join(queueDir, file),
        metaPath: names.has(metaFile) ? join(queueDir, metaFile) : null,
      };
    });
}

export function stateOf(state: QueueState, name: string): ItemState {
  return state[name] ?? { status: 'queued' };
}

// Items are uploaded in file name order, so "001-intro.mp4" goes before "002-...".
export function pickNext(items: QueueItem[], state: QueueState): ReadyItem | null {
  const ready = (item: QueueItem): item is ReadyItem =>
    item.metaPath !== null && canUpload(stateOf(state, item.name));
  return items.find(ready) ?? null;
}

export async function loadState(queueDir: string): Promise<QueueState> {
  try {
    return JSON.parse(await readFile(join(queueDir, STATE_FILE), 'utf8')) as QueueState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new AppError(`Couldn't read ${STATE_FILE} in ${queueDir}. Fix or delete the file.`);
  }
}

export async function saveState(queueDir: string, state: QueueState): Promise<void> {
  const path = join(queueDir, STATE_FILE);
  // Write then rename, so a crash never leaves half a file.
  await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2));
  await rename(`${path}.tmp`, path);
}

export async function readMetadata(metaPath: string): Promise<VideoMetadata> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(metaPath, 'utf8'));
  } catch {
    throw new AppError(`${metaPath} isn't valid JSON.`);
  }
  const result = parseMetadata(raw);
  if (!result.ok) throw new AppError(`${metaPath} has problems:\n- ${result.errors.join('\n- ')}`);
  return result.value;
}

export async function deleteItemFiles(
  item: QueueItem,
  thumbnailPath: string | null,
): Promise<void> {
  const paths = [item.videoPath, item.metaPath, thumbnailPath].filter(
    (p): p is string => p !== null,
  );
  await Promise.all(paths.map((path) => rm(path, { force: true })));
}
