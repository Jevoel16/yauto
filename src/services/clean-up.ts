import { basename, join } from 'node:path';
import type { ItemEvent, ItemState } from '../queue/item-machine.ts';
import {
  deleteFile,
  readMetadata,
  readThumbnailName,
  stateOf,
  type QueueItem,
  type QueueState,
} from '../queue/queue.ts';
import { readSubtitles, subtitlePath } from '../queue/subtitles.ts';
import { addYouTubeSubtitles } from '../youtube/captions.ts';
import { addToPlaylist } from '../youtube/playlists.ts';
import { getProcessing } from '../youtube/status.ts';

type Uploaded = Extract<ItemState, { status: 'uploaded' }>;

export type CleanUpContext = {
  queueDir: string;
  items: QueueItem[];
  state: QueueState;
  apply: (item: QueueItem, event: ItemEvent) => Promise<void>;
  getToken: () => Promise<string>;
  // Why another site still needs the video, or null.
  neededBy: (item: QueueItem) => Promise<string | null>;
  log: (line: string) => void;
};

// Deletes the local files of videos YouTube has finished processing.
// A problem with one is logged and tried again next run, so it never holds up the queue.
export async function cleanUp(ctx: CleanUpContext): Promise<void> {
  for (const item of ctx.items) {
    const current = stateOf(ctx.state, item);
    if (current.status !== 'uploaded') continue;
    try {
      await cleanUpItem(ctx, item, current);
    } catch (error) {
      ctx.log(`Warning: ${item.name} wasn't cleaned up: ${(error as Error).message}`);
    }
  }
}

async function cleanUpItem(ctx: CleanUpContext, item: QueueItem, current: Uploaded) {
  const { apply, log } = ctx;
  const link = `https://youtu.be/${current.videoId}`;
  if (ctx.state[item.name]?.file === undefined) {
    log(`${item.name} may already be on YouTube as ${link}. Check, then delete or rename it.`);
    return;
  }

  const processing = await getProcessing(await ctx.getToken(), current.videoId);
  switch (processing.status) {
    case 'processing':
      log(`YouTube is still processing ${item.name}. Its files stay until that's done.`);
      return;
    case 'missing':
      log(
        `${link} (${item.name}) isn't on the channel you're signed in to. Its files were kept. If you deleted it there, delete them too. If you use another channel, run auth again.`,
      );
      return;
    case 'failed':
      log(`${item.name} has a problem on YouTube: ${processing.error} Its files were kept.`);
      return apply(item, { type: 'PROCESSING_FAILED', error: processing.error });
    case 'processed': {
      const needed = await ctx.neededBy(item);
      if (needed) {
        log(`Kept ${item.name} for Facebook: ${needed}`);
        return;
      }
      const thumbnail = await unusedThumbnail(ctx, item, current);
      const subtitles = await finishedSubtitles(ctx, item, current);
      if (!current.playlistSet) await joinPlaylist(ctx, item, current.videoId);
      // The video goes last: while it's here, the next run tries again if one of these fails.
      if (thumbnail) await deleteFile(thumbnail);
      if (subtitles) await deleteFile(subtitles);
      if (item.metaPath) await deleteFile(item.metaPath);
      await deleteFile(item.videoPath);
      await apply(item, { type: 'FILES_DELETED' });
      log(`Deleted the local files for ${item.name}.`);
    }
  }
}

// Tried after the upload and once more in the clean-up. A problem never holds the video back.
export async function joinPlaylist(
  { apply, getToken, log }: Pick<CleanUpContext, 'apply' | 'getToken' | 'log'>,
  item: QueueItem,
  videoId: string,
): Promise<void> {
  if (item.metaPath === null) return;
  try {
    const { playlist } = await readMetadata(item.metaPath, new Date(0));
    if (playlist === undefined) return;
    await addToPlaylist(await getToken(), playlist, videoId);
    await apply(item, { type: 'PLAYLIST_SET' });
    log(`Added ${item.name} to the playlist ${playlist}.`);
  } catch (error) {
    log(`Warning: ${(error as Error).message} ${item.name} isn't in its playlist yet.`);
  }
}

// The subtitle file to delete, or null when there is none or YouTube still doesn't have it.
async function finishedSubtitles(
  { apply, getToken, log }: CleanUpContext,
  item: QueueItem,
  current: Uploaded,
): Promise<string | null> {
  const path = subtitlePath(item.videoPath);
  if (current.subtitlesSet) return path;
  try {
    const srt = await readSubtitles(item.videoPath);
    if (srt === null || item.metaPath === null) return null;
    const { language } = await readMetadata(item.metaPath, new Date(0));
    await addYouTubeSubtitles(await getToken(), current.videoId, srt, language);
    await apply(item, { type: 'SUBTITLES_SET' });
    return path;
  } catch (error) {
    log(`Kept ${basename(path)}: ${(error as Error).message} Add it in YouTube Studio.`);
    return null;
  }
}

// The thumbnail to delete, or null when YouTube doesn't have it or another video still needs it.
async function unusedThumbnail(
  { items, queueDir, log }: CleanUpContext,
  item: QueueItem,
  current: Uploaded,
): Promise<string | null> {
  const name = await thumbnailOf(item);
  if (name === null) return null;
  if (!current.thumbnailSet) {
    log(`Kept ${name}: it never reached YouTube. Set it in YouTube Studio.`);
    return null;
  }
  for (const other of items) {
    if (other.name === item.name) continue;
    if ((await thumbnailOf(other))?.toLowerCase() === name.toLowerCase()) return null;
  }
  return join(queueDir, name);
}

async function thumbnailOf(item: QueueItem): Promise<string | null> {
  return item.metaPath ? readThumbnailName(item.metaPath).catch(() => null) : null;
}
