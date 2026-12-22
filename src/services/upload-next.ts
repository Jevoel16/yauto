import { join } from 'node:path';
import type { Config } from '../config.ts';
import { getAccessToken } from '../auth/oauth.ts';
import { transition, type ItemEvent } from '../queue/item-machine.ts';
import { withQueueLock } from '../queue/lock.ts';
import {
  deleteItemFiles,
  listItems,
  loadState,
  pickNext,
  readMetadata,
  saveState,
  stateOf,
  type QueueItem,
  type QueueState,
} from '../queue/queue.ts';
import { setThumbnail, uploadVideo } from '../youtube/upload.ts';

type Log = (line: string) => void;

// Uploads the next video in the queue, then deletes its local files.
export function uploadNext(config: Config, log: Log): Promise<void> {
  return withQueueLock(config.queueDir, () => uploadLocked(config, log));
}

async function uploadLocked(config: Config, log: Log): Promise<void> {
  const items = await listItems(config.queueDir);
  const state = await loadState(config.queueDir);

  const apply = async (name: string, event: ItemEvent) => {
    state[name] = transition(stateOf(state, name), event);
    await saveState(config.queueDir, state);
  };

  await recoverFromLastRun(config.queueDir, items, state, apply, log);

  const item = pickNext(items, state);
  if (!item) {
    log('Nothing to upload. Add a video and its .json file to the queue folder.');
    return;
  }

  const meta = await readMetadata(item.metaPath);
  const thumbnailPath = meta.thumbnail ? join(config.queueDir, meta.thumbnail) : null;
  const accessToken = await getAccessToken(config);

  await apply(item.name, { type: 'START_UPLOAD' });
  log(`Uploading ${item.name}...`);
  let videoId: string;
  try {
    videoId = await uploadVideo(accessToken, item.videoPath, meta);
  } catch (error) {
    await apply(item.name, { type: 'UPLOAD_FAILED', error: (error as Error).message });
    throw error;
  }
  await apply(item.name, { type: 'UPLOAD_OK', videoId });
  log(`Uploaded: https://youtu.be/${videoId}`);

  if (thumbnailPath) {
    try {
      await setThumbnail(accessToken, videoId, thumbnailPath);
    } catch (error) {
      // The video is already live, so a thumbnail problem must not trigger a re-upload.
      log(`Warning: ${(error as Error).message} Set it in YouTube Studio instead.`);
    }
  }

  await deleteItemFiles(item, thumbnailPath);
  await apply(item.name, { type: 'FILES_DELETED' });
  log(`Deleted the local files for ${item.name}.`);
}

async function recoverFromLastRun(
  queueDir: string,
  items: QueueItem[],
  state: QueueState,
  apply: (name: string, event: ItemEvent) => Promise<void>,
  log: Log,
): Promise<void> {
  for (const item of items) {
    const current = stateOf(state, item.name);
    if (current.status === 'uploading') {
      // We hold the lock, so no other process can still be sending it.
      log(`${item.name} was interrupted last time. It will be retried.`);
      await apply(item.name, { type: 'INTERRUPTED' });
    } else if (current.status === 'uploaded') {
      // Uploaded last run but the files weren't deleted yet.
      const meta = item.metaPath ? await readMetadata(item.metaPath).catch(() => null) : null;
      const thumb = meta?.thumbnail ? join(queueDir, meta.thumbnail) : null;
      await deleteItemFiles(item, thumb);
      await apply(item.name, { type: 'FILES_DELETED' });
      log(`Deleted the leftover files for ${item.name}.`);
    }
  }
}
