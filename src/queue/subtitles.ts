import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, parse } from 'node:path';
import { AppError } from '../errors.ts';

export const LANGUAGES = ['en', 'fil'] as const;
export type Language = (typeof LANGUAGES)[number];

// Facebook's limit. YouTube takes much more.
const MAX_BYTES = 200_000;
const CUE = /^\d+\s*\r?\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/m;

// "001-intro.mp4" goes with "001-intro.srt".
export const subtitlePath = (videoPath: string) =>
  join(dirname(videoPath), `${parse(videoPath).name}.srt`);

// Null when the video has no subtitle file.
export async function readSubtitles(videoPath: string): Promise<string | null> {
  const path = subtitlePath(videoPath);
  try {
    if ((await stat(path)).size > MAX_BYTES) {
      throw new AppError(`${basename(path)} is over 200 KB, which is too big for subtitles.`);
    }
    const text = await readFile(path, 'utf8');
    if (!CUE.test(text)) throw new AppError(`${basename(path)} isn't a valid .srt file.`);
    return text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
