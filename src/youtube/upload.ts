import { openAsBlob } from 'node:fs';
import { extname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { VideoMetadata } from '../queue/metadata.ts';
import { request } from '../http.ts';
import { apiError } from './api.ts';
import { AppError, RetryableError, TryLaterError } from '../errors.ts';

const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3';

export function buildVideoResource(meta: VideoMetadata) {
  return {
    snippet: {
      title: meta.title,
      description: meta.description,
      tags: meta.tags,
      categoryId: meta.categoryId,
    },
    status: {
      // YouTube only schedules private videos; it makes them public at publishAt.
      privacyStatus: meta.publishAt ? 'private' : meta.privacy,
      ...(meta.publishAt && { publishAt: meta.publishAt }),
      selfDeclaredMadeForKids: meta.madeForKids,
    },
  };
}

type SendResult = { status: 'complete'; videoId: string } | { status: 'partial'; offset: number };

export type UploadJob = {
  getToken: () => Promise<string>;
  videoPath: string;
  // Read only when a new session is opened: an open session already has its metadata.
  getMetadata: () => Promise<VideoMetadata>;
  // The session of an earlier try. `canResume` is false when the metadata changed since then.
  resume?: { url: string; canResume: boolean } | undefined;
  // Called before any video bytes are sent, and with null when a session is given up.
  saveSession: (url: string | null) => Promise<void>;
  retryDelays?: number[];
};

const RETRY_DELAYS_MS = [2_000, 10_000, 30_000];

async function openSession(job: UploadJob, size: number): Promise<string> {
  const res = await request(`${UPLOAD_URL}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await job.getToken()}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(size),
      'X-Upload-Content-Type': 'video/*',
    },
    body: JSON.stringify(buildVideoResource(await job.getMetadata())),
  });
  if (!res.ok) throw await apiError(res, 'Starting the upload');
  const location = res.headers.get('location');
  if (!location) throw new AppError('YouTube did not return an upload URL. Try again later.');
  return location;
}

// 308 means YouTube has only part of the file. Range says which part, or is missing for none.
async function readResult(res: Response): Promise<SendResult> {
  if (res.status === 308) {
    const last = /^bytes=0-(\d+)$/.exec(res.headers.get('range') ?? '')?.[1];
    return { status: 'partial', offset: last === undefined ? 0 : Number(last) + 1 };
  }
  if (!res.ok) throw await apiError(res, 'Uploading the video');
  const video = (await res.json()) as { id?: string };
  if (!video.id) throw new AppError('YouTube accepted the upload but returned no video id.');
  return { status: 'complete', videoId: video.id };
}

// Asks YouTube how much of an earlier upload it has. Null means the session no longer exists.
async function checkSession(url: string, token: string, size: number): Promise<SendResult | null> {
  const res = await request(url, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Range': `bytes */${size}` },
    redirect: 'manual',
  });
  if (res.status === 404 || res.status === 410) return null;
  try {
    return await readResult(res);
  } catch (error) {
    if (error instanceof RetryableError || error instanceof TryLaterError || res.ok) throw error;
    // Any other refusal doesn't say whether the video arrived, so sending it again could post it twice.
    throw new AppError(
      `${(error as Error).message} The video may already be on YouTube, so it wasn't sent again. Check YouTube Studio.`,
    );
  }
}

async function sendFrom(
  url: string,
  token: string,
  file: Blob,
  offset: number,
): Promise<SendResult> {
  const res = await request(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'video/*',
      ...(offset > 0 && { 'Content-Range': `bytes ${offset}-${file.size - 1}/${file.size}` }),
    },
    body: offset > 0 ? file.slice(offset) : file,
    redirect: 'manual',
  });
  return readResult(res);
}

// Before sending again it asks YouTube what it already has, so a lost reply never means a second video.
export async function uploadVideo(job: UploadJob): Promise<string> {
  const file = await openAsBlob(job.videoPath);
  const delays = job.retryDelays ?? RETRY_DELAYS_MS;
  let url = job.resume?.url ?? null;
  let canResume = job.resume?.canResume ?? true;

  for (let failures = 0; ; failures++) {
    try {
      let offset = 0;
      if (url !== null) {
        const known = await checkSession(url, await job.getToken(), file.size);
        if (known?.status === 'complete') return known.videoId;
        if (known && canResume) offset = known.offset;
        else {
          url = null;
          await job.saveSession(null);
        }
      }
      if (url === null) {
        url = await openSession(job, file.size);
        canResume = true;
        await job.saveSession(url);
      }
      const sent = await sendFrom(url, await job.getToken(), file, offset);
      if (sent.status === 'complete') return sent.videoId;
      throw new RetryableError('YouTube got only part of the video.');
    } catch (error) {
      const delay = delays[failures];
      if (!(error instanceof RetryableError) || delay === undefined) throw error;
      await sleep(delay);
    }
  }
}

export async function setThumbnail(
  accessToken: string,
  videoId: string,
  imagePath: string,
): Promise<void> {
  const type = extname(imagePath).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
  const res = await request(`${UPLOAD_URL}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': type },
    body: await openAsBlob(imagePath),
  });
  if (!res.ok) throw await apiError(res, 'Setting the thumbnail');
}
