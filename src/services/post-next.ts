import type { Config } from '../config.ts';
import { AppError, RetryableError, TryLaterError } from '../errors.ts';
import { loadLogin, requireKeys, type FacebookLogin } from '../facebook/auth.ts';
import { postKind, readInfo, type VideoInfo } from '../facebook/format.ts';
import {
  addFacebookSubtitles,
  checkPost,
  deletePost,
  listPageVideos,
  publishReel,
  publishVideo,
  sendReel,
  sendVideo,
} from '../facebook/publish.ts';
import { withQueueLock } from '../queue/lock.ts';
import {
  MAX_POST_ATTEMPTS,
  canPost,
  canRemove,
  postTransition,
  type PostEvent,
  type PostState,
} from '../queue/post-machine.ts';
import { loadPosts, planPost, postOf, savePosts, type Posts } from '../queue/posts.ts';
import { listItems, readMetadata, type QueueItem, type ReadyItem } from '../queue/queue.ts';
import { planReleases } from '../queue/releases.ts';
import { readSubtitles } from '../queue/subtitles.ts';

type Log = (line: string) => void;
type Apply = (item: QueueItem, event: PostEvent) => Promise<void>;
type ReadInfo = (path: string) => Promise<VideoInfo>;

const NOT_CONNECTED = 'Facebook isn’t connected yet. Run: npm run dev -- facebook-auth';
const messageOf = (error: unknown) => (error as Error).message;

// Posts today's videos to the Facebook Page, and checks on the ones sent before.
export function postNext(config: Config, log: Log, read: ReadInfo = readInfo): Promise<void> {
  return withQueueLock(config.queueDir, () => postLocked(config, log, read));
}

async function postLocked(config: Config, log: Log, read: ReadInfo): Promise<void> {
  const { appId } = requireKeys(config);
  const login = await loadLogin(config);
  if (!login) throw new AppError(NOT_CONNECTED);
  const items = await listItems(config.queueDir);
  const posts = await loadPosts(config.queueDir);
  const apply: Apply = async (item, event) => {
    posts[item.file] = { ...postTransition(postOf(posts, item), event), name: item.name };
    await savePosts(config.queueDir, posts);
  };

  for (const item of items) await settle(login, item, posts, apply, log);

  const today = await findToday(items, posts, log);
  if (today.length === 0) log('Nothing to post to Facebook.');
  for (const item of today) await postItem({ login, appId, apply, read, log }, item);
}

type PostContext = {
  login: FacebookLogin;
  appId: string;
  apply: Apply;
  read: ReadInfo;
  log: Log;
};

async function postItem(context: PostContext, item: ReadyItem): Promise<void> {
  const { login, appId, apply, read, log } = context;
  const { title, description } = await readMetadata(item.metaPath, new Date(0));
  const text = { title, description };

  await apply(item, { type: 'START' });
  log(`Posting ${item.name} to ${login.pageName}...`);
  let asked = false;
  const askToPublish = async (videoId?: string) => {
    await apply(item, { type: 'PUBLISH', ...(videoId !== undefined && { videoId }) });
    asked = true;
  };
  try {
    let videoId: string;
    if (postKind(await read(item.videoPath)) === 'reel') {
      videoId = await sendReel(login, item.videoPath);
      await askToPublish(videoId);
      await publishReel(login, videoId, text);
    } else {
      const handle = await sendVideo(login, appId, item.videoPath);
      await askToPublish();
      videoId = await publishVideo(login, handle, text);
    }
    await apply(item, { type: 'ACCEPTED', videoId });
  } catch (error) {
    await apply(item, toEvent(error, asked));
    throw error;
  }
  log(`Facebook accepted ${item.name}. The next run checks that it went live.`);
}

function toEvent(error: unknown, asked: boolean): PostEvent {
  if (asked && error instanceof RetryableError) return { type: 'NO_ANSWER' };
  const type = error instanceof TryLaterError ? 'POSTPONED' : 'FAILED';
  return { type, error: messageOf(error) };
}

// Finishes what an earlier run left open. A problem with one video never holds up the others.
async function settle(
  login: FacebookLogin,
  item: QueueItem,
  posts: Posts,
  apply: Apply,
  log: Log,
): Promise<void> {
  const stopped = postOf(posts, item);
  // We hold the lock, so no other process can still be sending it.
  if (stopped.status === 'sending') {
    log(`${item.name} was interrupted last time. It will be sent again.`);
    await apply(item, { type: 'FAILED', error: 'Sending was interrupted.' });
  }
  if (stopped.status === 'publishing') await apply(item, { type: 'NO_ANSWER' });

  const state = postOf(posts, item);
  if (state.status !== 'processing' && state.status !== 'unsure') return;
  try {
    const check = state.videoId ? await checkPost(login, state.videoId) : null;
    if (check?.status === 'published') {
      await sendSubtitles(login, item, state.videoId!, log);
      await apply(item, { type: 'CONFIRMED' });
      log(`${item.name} is live on Facebook.`);
    } else if (state.status === 'unsure') {
      log(`${item.name}: ${describePost(state, item.name)}`);
    } else if (check?.status === 'failed') {
      await apply(item, { type: 'PROCESSING_FAILED', error: check.error });
      log(`${item.name}: ${check.error}`);
    } else if (check?.status === 'unknown') {
      log(`Facebook doesn't say if ${item.name} is live. Check the Page, then delete it by hand.`);
    } else log(`Facebook is still processing ${item.name}.`);
  } catch (error) {
    log(`Warning: couldn't check ${item.name}: ${messageOf(error)}`);
  }
}

// Tried once: the post is live either way, so a problem here never holds it back.
async function sendSubtitles(
  login: FacebookLogin,
  item: QueueItem,
  videoId: string,
  log: Log,
): Promise<void> {
  try {
    const srt = await readSubtitles(item.videoPath);
    if (srt === null || item.metaPath === null) return;
    const { language } = await readMetadata(item.metaPath, new Date(0));
    await addFacebookSubtitles(login, videoId, srt, language);
    log(`Added the subtitles to ${item.name} on Facebook.`);
  } catch (error) {
    log(`Warning: ${messageOf(error)} Add the subtitles on the Page by hand.`);
  }
}

async function findToday(items: QueueItem[], posts: Posts, log: Log): Promise<ReadyItem[]> {
  const ready: ReadyItem[] = [];
  for (const item of items) {
    if (!canPost(postOf(posts, item))) continue;
    try {
      const plan = await planPost(item, posts);
      if (plan.status === 'ready' && item.metaPath) {
        ready.push({ ...item, metaPath: item.metaPath });
      } else if (plan.status !== 'ready') log(`Skipped ${item.name}: ${plan.reason}.`);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      log(`Skipped ${item.name}. ${error.message}`);
    }
  }
  const [today = []] = planReleases(ready.map((item) => item.name));
  return today.map((name) => ready.find((item) => item.name === name)!);
}

export function retryPost(config: Config, name: string, log: Log): Promise<void> {
  return withQueueLock(config.queueDir, async () => {
    const item = (await listItems(config.queueDir)).find((i) => i.name === name);
    if (!item) throw new AppError(`There is no ${name} in the queue folder.`);
    const posts = await loadPosts(config.queueDir);
    let state = postOf(posts, item);
    // We hold the lock, so no other process can still be sending it.
    if (state.status === 'sending') {
      state = postTransition(state, { type: 'FAILED', error: 'Sending was interrupted.' });
    } else if (state.status === 'publishing') {
      state = postTransition(state, { type: 'NO_ANSWER' });
    }
    if (!['failed', 'unsure', 'removed'].includes(state.status)) {
      throw new AppError(`${name} is ${state.status} on Facebook, so there is nothing to retry.`);
    }
    posts[item.file] = { ...postTransition(state, { type: 'RESET' }), name };
    await savePosts(config.queueDir, posts);
    log(`${name} is waiting for Facebook again.`);
  });
}

export async function showPage(config: Config, log: Log): Promise<void> {
  const login = await loadLogin(config);
  if (!login) throw new AppError(NOT_CONNECTED);
  const videos = await listPageVideos(login);
  if (videos.length === 0) log(`There are no videos on ${login.pageName}.`);
  for (const { id, title, createdAt } of videos) log(`${id}  ${createdAt.slice(0, 10)}  ${title}`);
}

// For a video posted by hand, which Yauto only knows by its id on Facebook.
export async function removeFromPage(config: Config, videoId: string, log: Log): Promise<void> {
  const login = await loadLogin(config);
  if (!login) throw new AppError(NOT_CONNECTED);
  const video = (await listPageVideos(login)).find(({ id }) => id === videoId);
  if (!video) throw new AppError(`There is no video ${videoId} on ${login.pageName}.`);
  await deletePost(login, videoId);
  log(`Deleted "${video.title}" from Facebook.`);
}

// Deletes a video from the Page, or keeps one that wasn't posted yet from going there.
export function removePost(config: Config, name: string, log: Log): Promise<void> {
  return withQueueLock(config.queueDir, async () => {
    const item = (await listItems(config.queueDir)).find((i) => i.name === name);
    if (!item) throw new AppError(`There is no ${name} in the queue folder.`);
    const posts = await loadPosts(config.queueDir);
    const state = postOf(posts, item);
    if (!canRemove(state)) {
      throw new AppError(`Can't remove ${name}: ${describePost(state, name)}`);
    }
    const videoId = 'videoId' in state ? state.videoId : undefined;
    if (videoId !== undefined) {
      const login = await loadLogin(config);
      if (!login) throw new AppError(NOT_CONNECTED);
      await deletePost(login, videoId);
    }
    posts[item.file] = { ...postTransition(state, { type: 'REMOVE' }), name };
    await savePosts(config.queueDir, posts);
    log(videoId ? `Deleted ${name} from Facebook.` : `${name} won't be posted to Facebook.`);
  });
}

export function describePost(state: PostState, name: string): string {
  switch (state.status) {
    case 'waiting':
      return 'waiting';
    case 'sending':
      return 'sending now, or interrupted and retried on the next run';
    case 'publishing':
      return 'publishing now, or interrupted';
    case 'unsure':
      return `may already be on the Page: Facebook never answered. Look there first. If it isn't, run: facebook-retry ${name}. If it is, delete the video from the queue folder.`;
    case 'processing':
      return 'sent, Facebook is processing it';
    case 'posted':
      return 'live';
    case 'removed':
      return 'removed, stays off Facebook';
    case 'failed':
      return state.attempts < MAX_POST_ATTEMPTS
        ? `failed, retries next run: ${state.error}`
        : `failed and is skipped: ${state.error} Fix it, then run: facebook-retry ${name}`;
  }
}

// One line per video for the queue command. Null when Facebook isn't connected.
export async function describePosts(
  config: Config,
): Promise<((item: QueueItem) => Promise<string>) | null> {
  if (!(await loadLogin(config))) return null;
  const posts = await loadPosts(config.queueDir);
  return async (item) => {
    const state = postOf(posts, item);
    if (state.status !== 'waiting') return describePost(state, item.name);
    try {
      const plan = await planPost(item, posts);
      return plan.status === 'ready' ? 'waiting' : `skipped: ${plan.reason}`;
    } catch (error) {
      return `skipped: ${messageOf(error)}`;
    }
  };
}

// Why a video YouTube has finished with must stay on disk, or null when Facebook doesn't need it.
export async function neededByFacebook(config: Config, item: QueueItem): Promise<string | null> {
  if (item.metaPath === null || !(await loadLogin(config))) return null;
  const posts = await loadPosts(config.queueDir);
  const state = postOf(posts, item);
  if (state.status === 'posted' || state.status === 'removed') return null;
  if (canPost(state) && (await planPost(item, posts)).status === 'never') return null;
  return describePost(state, item.name);
}
