import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { AppError } from '../errors.ts';

// ffmpeg-static is CommonJS and its types don't match a default import under nodenext.
const ffmpegPath = createRequire(import.meta.url)('ffmpeg-static') as string | null;

// Shorts can be up to 3 minutes long.
export const MAX_SHORT_SECONDS = 180;

// Accepts "75", "1:15" or "0:01:15" and returns seconds.
export function parseTime(text: string): number {
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(text)) {
    throw new AppError(`"${text}" isn't a time. Use seconds (75) or m:ss (1:15).`);
  }
  return text
    .split(':')
    .map(Number)
    .reduce((total, part) => total * 60 + part, 0);
}

export function buildCutArgs(input: string, output: string, start: number, end: number): string[] {
  const duration = end - start;
  if (duration <= 0) throw new AppError('The end time must be after the start time.');
  if (duration > MAX_SHORT_SECONDS) {
    throw new AppError(
      `A Short can be at most ${MAX_SHORT_SECONDS} seconds. This one is ${duration}.`,
    );
  }
  return [
    '-y',
    '-ss',
    String(start),
    '-i',
    input,
    '-t',
    String(duration),
    // Crop the middle of a landscape video to 9:16, then scale to 1080x1920.
    '-vf',
    'crop=ih*9/16:ih,scale=1080:1920,setsar=1',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-movflags',
    '+faststart',
    // The output is a .part file, so ffmpeg can't guess the format from its name.
    '-f',
    'mp4',
    output,
  ];
}

export function runFfmpeg(args: string[]): Promise<void> {
  if (!ffmpegPath)
    throw new AppError('ffmpeg is missing for this platform. Run npm install again.');
  const binary = ffmpegPath;
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on('error', (error) => reject(new AppError(`Couldn't start ffmpeg: ${error.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else
        reject(
          new AppError(
            `ffmpeg failed (exit ${code}):\n${stderr.trim().split('\n').slice(-5).join('\n')}`,
          ),
        );
    });
  });
}
