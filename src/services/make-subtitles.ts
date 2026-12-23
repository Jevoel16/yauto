import { basename } from 'node:path';
import type { Config } from '../config.ts';
import { AppError } from '../errors.ts';
import { withQueueLock } from '../queue/lock.ts';
import { listItems, readMetadata, type QueueItem } from '../queue/queue.ts';
import { readSubtitles, subtitlePath } from '../queue/subtitles.ts';
import { transcribe } from '../subtitles/transcribe.ts';

type Log = (line: string) => void;

// Writes a .srt for each queued video that has none. One you made or corrected is never replaced.
export function makeSubtitles(
  config: Config,
  only: string | undefined,
  log: Log,
  listen: typeof transcribe = transcribe,
): Promise<void> {
  return withQueueLock(config.queueDir, async () => {
    const items = await listItems(config.queueDir);
    const wanted = only === undefined ? items : items.filter((item) => item.name === only);
    if (only !== undefined && wanted.length === 0) {
      throw new AppError(`There is no ${only} in the queue folder.`);
    }
    let made = 0;
    for (const item of wanted) {
      try {
        if (await makeOne(config, item, log, listen)) made++;
      } catch (error) {
        if (!(error instanceof AppError) || only !== undefined) throw error;
        log(`Skipped ${item.name}. ${error.message}`);
      }
    }
    if (made === 0) log('No subtitles to write.');
  });
}

async function makeOne(
  config: Config,
  item: QueueItem,
  log: Log,
  listen: typeof transcribe,
): Promise<boolean> {
  const output = subtitlePath(item.videoPath);
  if ((await readSubtitles(item.videoPath)) !== null) {
    log(`${item.name} already has ${basename(output)}.`);
    return false;
  }
  if (item.metaPath === null) {
    log(`Skipped ${item.name}: it needs its .json file first, which says the language.`);
    return false;
  }
  // The language is the only thing needed, so a publishAt that has passed doesn't matter.
  const { language } = await readMetadata(item.metaPath, new Date(0));
  log(`Listening to ${item.name}...`);
  await listen(item.videoPath, output, config.whisperModel, language);
  log(`Wrote ${basename(output)}. Read it through before you upload: names are often misheard.`);
  return true;
}
