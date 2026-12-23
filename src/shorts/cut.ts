import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { pipeline } from 'node:stream/promises';
import { AppError } from '../errors.ts';

// ffmpeg-static is CommonJS and its types don't match a default import under nodenext.
const ffmpegPath = createRequire(import.meta.url)('ffmpeg-static') as string | null;

// SHA-256 of ffmpeg-static's release b6.1.1 from GitHub, because npm install doesn't check the download.
const FFMPEG_SHA256: Record<string, string> = {
  'darwin-arm64': 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
  'darwin-x64': 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894',
  'linux-arm64': '6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce',
  'linux-x64': 'e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99',
  'win32-x64': '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
};

export async function checkFile(path: string, expected: string): Promise<void> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  if (hash.digest('hex') !== expected) {
    throw new AppError(`${path} isn't the official build. Delete node_modules and run npm ci.`);
  }
}

// Shorts can be up to 3 minutes long.
export const MAX_SHORT_SECONDS = 180;

// Accepts "75", "1:15" or "0:01:15" and returns seconds.
export function parseTime(text: string): number {
  if (!/^\d+(:[0-5]?\d){0,2}(\.\d+)?$/.test(text)) {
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

// ffmpeg prints "Duration: 00:01:05.20", or "N/A" for a file with nothing in it.
export function parseDuration(output: string): number {
  const match = /Duration: (\d+):(\d+):([\d.]+)/.exec(output);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
}

// ffmpeg calls a cut past the end of the video a success, so check what it really wrote.
export async function checkLength(path: string, expected: number): Promise<void> {
  const args = ['-hide_banner', '-nostats', '-i', path, '-c', 'copy', '-f', 'null', '-'];
  // An empty cut has no streams, which makes ffmpeg fail here.
  const seconds = await runFfmpeg(args).then(parseDuration, () => 0);
  if (seconds === 0 || seconds < expected - 1) {
    throw new AppError(
      `The video ends too early: only ${seconds} of the ${Number(expected.toFixed(2))} seconds are there. Pick an earlier time.`,
    );
  }
}

// Returns the end of what ffmpeg printed.
export async function runFfmpeg(args: string[]): Promise<string> {
  if (!ffmpegPath)
    throw new AppError('ffmpeg is missing for this platform. Run npm install again.');
  const binary = ffmpegPath;
  const expected = FFMPEG_SHA256[`${process.platform}-${process.arch}`];
  if (!expected)
    throw new AppError(`There is no checked ffmpeg for ${process.platform}-${process.arch}.`);
  await checkFile(binary, expected);
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on('error', (error) => reject(new AppError(`Couldn't start ffmpeg: ${error.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve(stderr);
      else
        reject(
          new AppError(
            `ffmpeg failed (exit ${code}):\n${stderr.trim().split('\n').slice(-5).join('\n')}`,
          ),
        );
    });
  });
}
