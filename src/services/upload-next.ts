import { join } from 'node:path';
import type { Config } from '../config.ts';
import { getAccessToken } from '../auth/oauth.ts';
import { transition, type ItemEvent, type Session } from '../queue/item-machine.ts';
import { AppError, ConflictError, TryLaterError } from '../errors.ts';
import { withQueueLock } from '../queue/lock.ts';
import {
  fingerprint,
  findReady,
  followRenames,
  listItems,
  loadState,
  readMetadata,
  readThumbnailName,
  saveState,
  sessionOf,
  stateOf,
  type QueueItem,
  type QueueState,
  type ReadyItem,
} from '../queue/queue.ts';
import { cleanUp, joinPlaylist } from './clean-up.ts';
import { neededByFacebook } from './post-next.ts';
import { deleteReleased } from './topics.ts';
import { planReleases, uploadedNames } from '../queue/releases.ts';
import { readSubtitles } from '../queue/subtitles.ts';
import { addYouTubeSubtitles } from '../youtube/captions.ts';
import { setThumbnail, uploadVideo } from '../youtube/upload.ts';

type Log = (line: string) => void;

export type UploadOptions = {
  // The video the user confirmed. If another one is next by now, nothing is sent.
  expected?: string;
  retryDelays?: number[];
};

type Context = {
  config: Config;
  state: QueueState;
  apply: (item: QueueItem, event: ItemEvent) => Promise<void>;
  getToken: () => Promise<string>;
  retryDelays?: number[] | undefined;
  log: Log;
};

// Uploads today's video with its other versions, and deletes the files of ones YouTube has finished with.
export function uploadNext(config: Config, log: Log, options: UploadOptions = {}): Promise<void> {
  return withQueueLock(config.queueDir, () => uploadLocked(config, log, options));
}

async function uploadLocked(config: Config, log: Log, options: UploadOptions): Promise<void> {
  const { expected } = options;
  const items = await listItems(config.queueDir);
  const state = followRenames(items, await loadState(config.queueDir));

  const apply = async (item: QueueItem, event: ItemEvent) => {
    state[item.name] = { ...transition(stateOf(state, item), event), file: item.file };
    await saveState(config.queueDir, state);
  };

  for (const item of items) {
    // We hold the lock, so no other process can still be sending it.
    if (stateOf(state, item).status !== 'uploading') continue;
    log(`${item.name} was interrupted last time. It will be retried.`);
    await apply(item, { type: 'INTERRUPTED' });
  }
  const getToken = () => getAccessToken(config);
  const neededBy = (item: QueueItem) => neededByFacebook(config, item);
  await cleanUp({ queueDir: config.queueDir, items, state, apply, getToken, neededBy, log });
  try {
    await deleteReleased(config, log);
  } catch (error) {
    // Only disk space is at stake, so today's upload goes ahead.
    log(`Warning: working files weren't deleted: ${(error as Error).message}`);
  }

  const { ready, problems } = await findReady(items, state);
  const [today = []] = planReleases(
    ready.map((item) => item.name),
    uploadedNames(state),
  );
  if (expected !== undefined && !today.includes(expected)) {
    throw new ConflictError(`${expected} is no longer next in the queue. Reload and try again.`);
  }
  if (today.length === 0 && problems.size > 0)
    throw new AppError([...problems.values()].join('\n'));
  for (const [name, problem] of problems) log(`Skipped ${name}. ${problem}`);
  if (today.length === 0) {
    log('Nothing to upload. Add a video and its .json file to the queue folder.');
    return;
  }

  const context = { config, state, apply, getToken, retryDelays: options.retryDelays, log };
  // From the dashboard, only the video the user confirmed goes out.
  for (const name of expected === undefined ? today : [expected]) {
    await uploadItem(
      context,
      ready.find((item) => item.name === name)!,
    );
  }
}

async function uploadItem(context: Context, item: ReadyItem): Promise<void> {
  const { config, state, apply, getToken, retryDelays, log } = context;
  // Checked before the attempt starts, so a broken sign-in doesn't use one up.
  await getToken();
  const thumbnail = await readThumbnailName(item.metaPath).catch(() => null);
  const thumbnailPath = thumbnail ? join(config.queueDir, thumbnail) : null;
  const metaPrint = await fingerprint(item.metaPath);
  const session: Session | undefined = sessionOf(stateOf(state, item));

  await apply(item, { type: 'START_UPLOAD' });
  log(`Uploading ${item.name}...`);
  let videoId: string;
  try {
    videoId = await uploadVideo({
      getToken,
      videoPath: item.videoPath,
      getMetadata: () => readMetadata(item.metaPath),
      resume: session && { url: session.url, canResume: session.meta === metaPrint },
      saveSession: (url) =>
        apply(item, { type: 'SESSION_CHANGED', session: url ? { url, meta: metaPrint } : null }),
      ...(retryDelays && { retryDelays }),
    });
  } catch (error) {
    const type = error instanceof TryLaterError ? 'POSTPONED' : 'UPLOAD_FAILED';
    await apply(item, { type, error: (error as Error).message });
    throw error;
  }
  log(`Uploaded: https://youtu.be/${videoId}`);
  await apply(item, { type: 'UPLOAD_OK', videoId });

  if (thumbnailPath) {
    try {
      await setThumbnail(await getToken(), videoId, thumbnailPath);
      await apply(item, { type: 'THUMBNAIL_SET' });
    } catch (error) {
      // The video is already live, so a thumbnail problem must not trigger a re-upload.
      log(`Warning: ${(error as Error).message} Set it in YouTube Studio instead.`);
    }
  }

  try {
    const srt = await readSubtitles(item.videoPath);
    if (srt !== null) {
      const { language } = await readMetadata(item.metaPath, new Date(0));
      await addYouTubeSubtitles(await getToken(), videoId, srt, language);
      await apply(item, { type: 'SUBTITLES_SET' });
      log('Added the subtitles.');
    }
  } catch (error) {
    // The video is already live, and the clean-up tries once more.
    log(`Warning: ${(error as Error).message}`);
  }

  await joinPlaylist(context, item, videoId);

  log(`${item.name} stays here until YouTube finishes processing it. A later run deletes it.`);
}
