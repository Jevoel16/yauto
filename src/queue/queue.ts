import { readdir, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { AppError } from '../errors.ts';
import { replaceFile } from '../files.ts';
import { canUpload, type ItemState, type Session } from './item-machine.ts';
import { THUMBNAIL_NAME, parseMetadata, type VideoMetadata } from './metadata.ts';

export type QueueItem = {
  name: string;
  videoPath: string;
  metaPath: string | null;
  // Tells a new video apart from an old one that had the same name.
  file: string;
};

export type ReadyItem = QueueItem & { metaPath: string };

type Entry = ItemState & { file?: string };
export type QueueState = Record<string, Entry>;

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi']);
const STATE_FILE = 'state.json';
export const POSTS_FILE = 'facebook-state.json';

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

// Entries saved before fingerprints have no `file`. A cleaned one had its video deleted, so this is a new one.
function belongsTo(entry: Entry, item: QueueItem): boolean {
  return entry.file === undefined ? entry.status !== 'cleaned' : entry.file === item.file;
}

export function stateOf(state: QueueState, item: QueueItem): ItemState {
  const entry = state[item.name];
  if (!entry || !belongsTo(entry, item)) return { status: 'queued' };
  const known = { ...entry };
  delete known.file;
  return known;
}

// Moves each entry to the name its video has now, so a renamed video isn't taken for a new one.
export function followRenames(items: QueueItem[], state: QueueState): QueueState {
  const rest = { ...state };
  const found: QueueState = {};
  const take = (item: QueueItem, name: string) => {
    found[item.name] = rest[name]!;
    delete rest[name];
  };
  const renamed = items.filter((item) => {
    const own = rest[item.name];
    if (!own || !belongsTo(own, item)) return true;
    take(item, item.name);
    return false;
  });
  for (const item of renamed) {
    const oldName = Object.keys(rest).find((name) => rest[name]!.file === item.file);
    if (oldName !== undefined) take(item, oldName);
  }
  return { ...rest, ...found };
}

// Whether this is a new video or the uploaded one saved again, only the user can tell.
function changedAfterUpload(state: QueueState, item: QueueItem): string | null {
  const entry = state[item.name];
  if (entry?.status !== 'uploaded' || belongsTo(entry, item)) return null;
  return `${item.name} changed after it was uploaded as https://youtu.be/${entry.videoId}. If this is a new video, give it another name. If not, delete it.`;
}

export async function loadState(queueDir: string): Promise<QueueState> {
  try {
    return JSON.parse(await readFile(join(queueDir, STATE_FILE), 'utf8')) as QueueState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new AppError(
      `Couldn't read ${STATE_FILE} in ${queueDir}. It isn't valid JSON, so fix it by hand. Don't delete it while videos are in the folder: they could go up twice.`,
    );
  }
}

export async function saveState(queueDir: string, state: QueueState): Promise<void> {
  await replaceFile(join(queueDir, STATE_FILE), JSON.stringify(state, null, 2));
}

export async function readMetadata(metaPath: string, now?: Date): Promise<VideoMetadata> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(metaPath, 'utf8'));
  } catch {
    throw new AppError(`${metaPath} isn't valid JSON.`);
  }
  const result = parseMetadata(raw, now);
  if (!result.ok) throw new AppError(`${metaPath} has problems:\n- ${result.errors.join('\n- ')}`);
  return result.value;
}

export function sessionOf(state: ItemState): Session | undefined {
  return 'session' in state ? state.session : undefined;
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
    const current = stateOf(state, item);
    if (!canUpload(current)) continue;
    // Its metadata file would be one the queue itself writes.
    const metaName = `${parse(item.name).name}.json`.toLowerCase();
    if (metaName === STATE_FILE || metaName === POSTS_FILE) {
      problems.set(item.name, `Give ${item.name} another name. The queue uses ${metaName}.`);
      continue;
    }
    const changed = changedAfterUpload(state, item);
    if (changed) {
      problems.set(item.name, changed);
      continue;
    }
    if (metaPath === null) continue;
    // YouTube may already have this one, so it has to be checked even if its metadata is now out of date.
    if (sessionOf(current)) {
      ready.push({ ...item, metaPath });
      continue;
    }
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

// Works even when the rest of the metadata is no longer valid, such as a publishAt that has passed.
export async function readThumbnailName(metaPath: string): Promise<string | null> {
  const raw = JSON.parse(await readFile(metaPath, 'utf8')) as { thumbnail?: unknown } | null;
  const name = raw?.thumbnail;
  return typeof name === 'string' && THUMBNAIL_NAME.test(name) ? name : null;
}

export const deleteFile = (path: string) => rm(path, { force: true });
