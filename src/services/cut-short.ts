import { access, mkdir, rename, rm } from 'node:fs/promises';
import { join, parse } from 'node:path';
import type { Config } from '../config.ts';
import { AppError } from '../errors.ts';
import { buildCutArgs, checkLength, parseTime, runFfmpeg } from '../shorts/cut.ts';

export function shortFileName(source: string, start: number): string {
  return `${parse(source).name}-short-${Math.floor(start)}s.mp4`;
}

// Cuts a vertical Short from one of your videos and puts it in the queue.
export async function cutShort(
  config: Config,
  source: string,
  startText: string,
  endText: string,
  log: (line: string) => void,
): Promise<void> {
  await access(source).catch(() => {
    throw new AppError(`Can't find ${source}.`);
  });
  const start = parseTime(startText);
  const end = parseTime(endText);
  await mkdir(config.queueDir, { recursive: true });
  const output = join(config.queueDir, shortFileName(source, start));

  const taken = await access(output).then(
    () => true,
    () => false,
  );
  if (taken) throw new AppError(`${output} already exists. Upload, move or delete it first.`);

  log(`Cutting ${end - start}s from ${source}...`);
  // The queue ignores .part files, so a cut that stops halfway can never be uploaded.
  const partial = `${output}.part`;
  try {
    await runFfmpeg(buildCutArgs(source, partial, start, end));
    await checkLength(partial, end - start);
    await rename(partial, output);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }

  const metaPath = output.replace(/\.mp4$/, '.json');
  log(`Saved ${output}.`);
  log(`It uploads once you add ${metaPath}, for example:`);
  log(JSON.stringify({ title: 'Your title #Shorts', description: '', tags: ['anime'] }, null, 2));
}
