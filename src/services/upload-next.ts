import { join } from 'node:path';
import type { Config } from '../config.ts';
import { getAccessToken } from '../auth/oauth.ts';
import { transition, type ItemEvent, type Session } from '../queue/item-machine.ts';
import { AppError, ConflictError, TryLaterError } from '../errors.ts';
import { withQueueLock } from '../queue/lock.ts';
import {
  deleteItemFiles,
  fingerprint,
  findReady,
  listItems,
  loadState,
  readMetadata,
  readThumbnailName,
  saveState,
  sessionOf,
  stateOf,
  type QueueItem,
  type QueueState,
} from '../queue/queue.ts';
import { setThumbnail, uploadVideo } from '../youtube/upload.ts';

type Log = (line: string) => void;

export type UploadOptions = {
  // The video the user confirmed. If another one is next by now, nothing is sent.
  expected?: string;
  retryDelays?: number[];
};

// Uploads the next video in the queue, then deletes its local files.
export function uploadNext(config: Config, log: Log, options: UploadOptions = {}): Promise<void> {
  return withQueueLock(config.queueDir, () => uploadLocked(config, log, options));
}

async function uploadLocked(config: Config, log: Log, options: UploadOptions): Promise<void> {
  const { expected } = options;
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

  // Checked before the attempt starts, so a broken sign-in doesn't use one up.
  const getToken = () => getAccessToken(config);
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
      ...(options.retryDelays && { retryDelays: options.retryDelays }),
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
