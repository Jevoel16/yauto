import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../errors.ts';
import { replaceFile } from '../files.ts';
import { canPost, type PostState } from './post-machine.ts';
import { POSTS_FILE, readMetadata, type QueueItem } from './queue.ts';

// Keyed by the video's size and modified time, so an entry follows its video when it's renamed.
export type Posts = Record<string, PostState & { name: string }>;

export async function loadPosts(queueDir: string): Promise<Posts> {
  try {
    return JSON.parse(await readFile(join(queueDir, POSTS_FILE), 'utf8')) as Posts;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new AppError(
      `Couldn't read ${POSTS_FILE} in ${queueDir}. Fix it by hand. Don't delete it: videos could be posted twice.`,
    );
  }
}

export const savePosts = (queueDir: string, posts: Posts) =>
  replaceFile(join(queueDir, POSTS_FILE), JSON.stringify(posts, null, 2));

export function postOf(posts: Posts, item: QueueItem): PostState {
  const entry = posts[item.file];
  if (!entry) return { status: 'waiting' };
  const known: PostState & { name?: string } = { ...entry };
  delete known.name;
  return known;
}

export type PostPlan =
  { status: 'ready' } | { status: 'later'; reason: string } | { status: 'never'; reason: string };

// Whether a video that hasn't been posted yet should go to Facebook.
export async function planPost(item: QueueItem, posts: Posts, now = new Date()): Promise<PostPlan> {
  if (item.metaPath === null) return { status: 'never', reason: 'no .json file' };
  // A time that has passed is fine here: that's when the post becomes due.
  const meta = await readMetadata(item.metaPath, new Date(0));
  if (!meta.facebook) return { status: 'never', reason: '"facebook" is false' };
  if (meta.privacy !== 'public') return { status: 'never', reason: `it's ${meta.privacy}` };
  if (meta.publishAt && new Date(meta.publishAt) > now) {
    return { status: 'later', reason: `waits until ${meta.publishAt}` };
  }
  const sameName = Object.entries(posts).some(
    ([file, entry]) => entry.name === item.name && file !== item.file && !canPost(entry),
  );
  if (sameName && !posts[item.file]) {
    return {
      status: 'later',
      reason: `a video called ${item.name} already went to Facebook. If this is a new one, rename it`,
    };
  }
  return { status: 'ready' };
}
