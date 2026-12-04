import { openAsBlob } from 'node:fs';
import { extname } from 'node:path';
import type { VideoMetadata } from '../queue/metadata.ts';
import { apiError } from './api.ts';
import { AppError } from '../errors.ts';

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

export async function uploadVideo(
  accessToken: string,
  videoPath: string,
  meta: VideoMetadata,
): Promise<string> {
  const file = await openAsBlob(videoPath);
  const auth = { Authorization: `Bearer ${accessToken}` };

  // Resumable upload: first send the metadata, then the bytes to the returned URL.
  const start = await fetch(`${UPLOAD_URL}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      ...auth,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(file.size),
      'X-Upload-Content-Type': 'video/*',
    },
    body: JSON.stringify(buildVideoResource(meta)),
  });
  if (!start.ok) throw await apiError(start, 'Starting the upload');
  const location = start.headers.get('location');
  if (!location) throw new AppError('YouTube did not return an upload URL. Try again later.');

  const sent = await fetch(location, {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'video/*' },
    body: file,
  });
  if (!sent.ok) throw await apiError(sent, 'Uploading the video');
  const video = (await sent.json()) as { id?: string };
  if (!video.id) throw new AppError('YouTube accepted the upload but returned no video id.');
  return video.id;
}

export async function setThumbnail(
  accessToken: string,
  videoId: string,
  imagePath: string,
): Promise<void> {
  const type = extname(imagePath).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
  const res = await fetch(`${UPLOAD_URL}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': type },
    body: await openAsBlob(imagePath),
  });
  if (!res.ok) throw await apiError(res, 'Setting the thumbnail');
}
