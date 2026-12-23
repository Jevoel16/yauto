import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { AppError } from '../errors.ts';
import type { Language } from '../queue/subtitles.ts';

// Whisper calls Filipino "tl".
const WHISPER_LANGUAGE: Record<Language, string> = { en: 'en', fil: 'tl' };

export function buildWhisperArgs(video: string, model: string, out: string, language: Language) {
  const options = [
    `model=${model}`,
    `language=${WHISPER_LANGUAGE[language]}`,
    // Up to an hour in one go. With shorter pieces Whisper mishears the words at every cut.
    'queue=3600',
    // Short enough for a phone.
    'max_len=42',
    `destination=${out}`,
    'format=srt',
  ];
  return [
    ...['-hide_banner', '-nostats', '-v', 'error', '-i', video, '-vn'],
    ...['-af', `whisper=${options.join(':')}`, '-f', 'null', '-'],
  ];
}

// FFmpeg counts from 0, but .srt files start at 1.
export function numberFromOne(srt: string): string {
  let count = 0;
  return srt.replace(/^\d+(?=\r?\n\d{2}:\d{2}:\d{2},)/gm, () => String(++count));
}

// Listens to a video and writes its .srt file. Runs offline, with the FFmpeg installed on this PC.
export async function transcribe(
  video: string,
  output: string,
  modelPath: string,
  language: Language,
): Promise<void> {
  await access(modelPath).catch(() => {
    throw new AppError(`There is no speech model at ${modelPath}. See docs/subtitles.md.`);
  });
  const model = basename(modelPath);
  if (!/^[\w.-]+$/.test(model)) throw new AppError('The speech model needs a plain file name.');
  // FFmpeg would read the ":" in "C:\" as the end of an option, so it runs inside the model's folder.
  const folder = resolve(dirname(modelPath));
  const temporary = `${randomUUID()}.srt`;
  try {
    await runFfmpeg(buildWhisperArgs(resolve(video), model, temporary, language), folder);
    const text = await readFile(join(folder, temporary), 'utf8').catch(() => '');
    if (!text.trim()) throw new AppError(`No speech was heard in ${basename(video)}.`);
    await writeFile(output, numberFromOne(text));
  } finally {
    await rm(join(folder, temporary), { force: true });
  }
}

// The ffmpeg-static build has no Whisper, so this one comes from the PATH.
function runFfmpeg(args: string[], cwd: string): Promise<void> {
  return new Promise((done, reject) => {
    const child = spawn('ffmpeg', args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-1000);
    });
    child.on('error', () =>
      reject(new AppError('FFmpeg 8 or newer is needed for subtitles. See docs/subtitles.md.')),
    );
    child.on('close', (code) => {
      if (code === 0) done();
      else if (/No such filter: 'whisper'/.test(stderr)) {
        reject(new AppError('Your FFmpeg has no Whisper support. See docs/subtitles.md.'));
      } else reject(new AppError(`Couldn't write the subtitles: ${stderr.trim()}`));
    });
  });
}
