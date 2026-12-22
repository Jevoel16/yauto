import { join } from 'node:path';
import type { Config } from '../config.ts';
import { getAccessToken } from '../auth/oauth.ts';
import { transition, type ItemEvent } from '../queue/item-machine.ts';
import { AppError, ConflictError } from '../errors.ts';
import { withQueueLock } from '../queue/lock.ts';
import {
  deleteItemFiles,
  findReady,
  listItems,
  loadState,
  readMetadata,
  saveState,
  stateOf,
  type QueueItem,
  type QueueState,
} from '../queue/queue.ts';
import { setThumbnail, uploadVideo } from '../youtube/upload.ts';

type Log = (line: string) => void;

// Uploads the next video in the queue, then deletes its local files.
// `expected` is the video the user confirmed. If another one is next by now, nothing is sent.
export function uploadNext(config: Config, log: Log, expected?: string): Promise<void> {
  return withQueueLock(config.queueDir, () => uploadLocked(config, log, expected));
}

async function uploadLocked(config: Config, log: Log, expected?: string): Promise<void> {
  const items = await listItems(config.queueDir);
  const state = await loadState(config.queueDir);

  const apply = async (item: QueueItem, event: ItemEvent) => {
    state[item.name] = { ...transition(stateOf(state, item), event), file: item.file };
    await saveState(config.queueDir, state);
  };

  await recoverFromLastRun(config.queueDir, items, state, apply, log);

  const { ready, problems } = await findReady(items, state);
  const item = ready[0];
  if (expected !== undefined && item?.name !== expected) {
    throw new ConflictError(`${expected} is no longer next in the queue. Reload and try again.`);
  }
  if (!item && problems.size > 0) throw new AppError([...problems.values()].join('\n'));
  for (const [name, problem] of problems) log(`Skipped ${name}. ${problem}`);
  if (!item) {
    log('Nothing to upload. Add a video and its .json file to the queue folder.');
    return;
  }

  const meta = await readMetadata(item.metaPath);
  const thumbnailPath = meta.thumbnail ? join(config.queueDir, meta.thumbnail) : null;
  const accessToken = await getAccessToken(config);

  await apply(item, { type: 'START_UPLOAD' });
  log(`Uploading ${item.name}...`);
  let videoId: string;
  try {
    videoId = await uploadVideo(accessToken, item.videoPath, meta);
  } catch (error) {
    await apply(item, { type: 'UPLOAD_FAILED', error: (error as Error).message });
    throw error;
  }
  await apply(item, { type: 'UPLOAD_OK', videoId });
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
  await apply(item, { type: 'FILES_DELETED' });
  log(`Deleted the local files for ${item.name}.`);
}

async function recoverFromLastRun(
  queueDir: string,
  items: QueueItem[],
  state: QueueState,
  apply: (item: QueueItem, event: ItemEvent) => Promise<void>,
  log: Log,
): Promise<void> {
  for (const item of items) {
    const current = stateOf(state, item);
    if (current.status === 'uploading') {
      // We hold the lock, so no other process can still be sending it.
      log(`${item.name} was interrupted last time. It will be retried.`);
      await apply(item, { type: 'INTERRUPTED' });
    } else if (current.status === 'uploaded') {
      if (state[item.name]?.file === undefined) {
        log(
          `${item.name} may already be on YouTube as https://youtu.be/${current.videoId}. Check, then delete or rename it.`,
        );
        continue;
      }
      // Uploaded last run but the files weren't deleted yet.
      const meta = item.metaPath ? await readMetadata(item.metaPath).catch(() => null) : null;
      const thumb = meta?.thumbnail ? join(queueDir, meta.thumbnail) : null;
      await deleteItemFiles(item, thumb);
      await apply(item, { type: 'FILES_DELETED' });
      log(`Deleted the leftover files for ${item.name}.`);
    }
  }
}
