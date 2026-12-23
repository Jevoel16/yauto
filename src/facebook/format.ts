import { AppError } from '../errors.ts';
import { parseDuration, runFfmpeg } from '../shorts/cut.ts';

export type VideoInfo = { seconds: number; width: number; height: number };
export type PostKind = 'reel' | 'video';

export function parseInfo(output: string): VideoInfo {
  const size = /Stream #0:\d+.*?: Video: .*?, (\d{2,5})x(\d{2,5})/.exec(output);
  return {
    seconds: parseDuration(output),
    width: Number(size?.[1] ?? 0),
    height: Number(size?.[2] ?? 0),
  };
}

// Limits from Meta's Reels Publishing API. Anything else goes out as a normal Page video.
export function postKind({ seconds, width, height }: VideoInfo): PostKind {
  const upright = height > width && width >= 540 && height >= 960;
  return upright && seconds >= 3 && seconds <= 90 ? 'reel' : 'video';
}

export async function readInfo(path: string): Promise<VideoInfo> {
  const args = ['-hide_banner', '-nostats', '-i', path, '-map', '0:v:0', '-c', 'copy'];
  const info = parseInfo(await runFfmpeg([...args, '-t', '1', '-f', 'null', '-']));
  if (info.seconds === 0 || info.width === 0) {
    throw new AppError(`Couldn't read the length and size of ${path}.`);
  }
  return info;
}
