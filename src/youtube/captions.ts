import { randomUUID } from 'node:crypto';
import { AppError } from '../errors.ts';
import { request } from '../http.ts';
import type { Language } from '../queue/subtitles.ts';
import { apiError } from './api.ts';

const CAPTIONS_URL = 'https://www.googleapis.com/upload/youtube/v3/captions';
const NAMES: Record<Language, string> = { en: 'English', fil: 'Filipino' };

export async function addYouTubeSubtitles(
  accessToken: string,
  videoId: string,
  srt: string,
  language: Language,
): Promise<void> {
  const boundary = `yauto-${randomUUID()}`;
  const snippet = { videoId, language, name: NAMES[language] };
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify({ snippet }),
    `--${boundary}`,
    'Content-Type: application/octet-stream',
    '',
    srt,
    `--${boundary}--`,
    '',
  ].join('\r\n');
  const res = await request(`${CAPTIONS_URL}?uploadType=multipart&part=snippet`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  // 409: an earlier try got through, but its answer was lost.
  if (res.ok || res.status === 409) return;
  if (res.status === 403) {
    const { message } = await apiError(res, 'Adding the subtitles');
    throw new AppError(`${message} If you signed in before subtitles were added, run auth again.`);
  }
  throw await apiError(res, 'Adding the subtitles');
}
