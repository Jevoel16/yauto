import { readdir, readFile, rename, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { AppError } from '../errors.ts';
import { canUpload, type ItemState } from './item-machine.ts';
import { parseMetadata, type VideoMetadata } from './metadata.ts';

export type QueueItem = {
  name: string;
  videoPath: string;
  metaPath: string | null;
  // Tells a new video apart from an old one that had the same name.
  file: string;
};

export type ReadyItem = QueueItem & { metaPath: string };

export type QueueState = Record<string, ItemState & { file?: string }>;

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi']);
const STATE_FILE = 'state.json';

export async function fingerprint(path: string): Promise<string> {
  const { size, mtimeMs } = await stat(path);
  return `${size}-${mtimeMs}`;
}

export async function listItems(queueDir: string): Promise<QueueItem[]> {
  await mkdir(queueDir, { recursive: true });
  const files = await readdir(queueDir);
  const names = new Set(files);

  const videos = files
    .filter((file) => VIDEO_EXTENSIONS.has(parse(file).ext.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return Promise.all(
    videos.map(async (file) => {
      const metaFile = `${parse(file).name}.json`;
      return {
        name: file,
        videoPath: join(queueDir, file),
        metaPath: names.has(metaFile) ? join(queueDir, metaFile) : null,
        file: await fingerprint(join(queueDir, file)),
      };
    }),
  );
}

export function stateOf(state: QueueState, item: QueueItem): ItemState {
  const entry = state[item.name];
  if (!entry) return { status: 'queued' };
  const { file, ...known } = entry;
  // Entries saved before fingerprints have no `file`. A cleaned one had its video deleted, so this is a new one.
  const replaced = file === undefined ? known.status === 'cleaned' : file !== item.file;
  return replaced ? { status: 'queued' } : known;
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

// Videos that can go out, in file name order, so "001-intro.mp4" goes before "002-...".
// One with bad metadata is set aside with the reason, so it never holds up the ones behind it.
export async function findReady(
  items: QueueItem[],
  state: QueueState,
): Promise<{ ready: ReadyItem[]; problems: Map<string, string> }> {
  const ready: ReadyItem[] = [];
  const problems = new Map<string, string>();
  for (const item of items) {
    const { metaPath } = item;
    if (metaPath === null || !canUpload(stateOf(state, item))) continue;
    try {
      await readMetadata(metaPath);
      ready.push({ ...item, metaPath });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      problems.set(item.name, error.message);
    }
  }
  return { ready, problems };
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
