import { request } from '../http.ts';
import { apiError } from './api.ts';

const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';

export type Processing =
  | { status: 'processing' }
  | { status: 'processed' }
  | { status: 'missing' }
  | { status: 'failed'; error: string };

type VideoStatus = { uploadStatus?: string; failureReason?: string; rejectionReason?: string };

// YouTube returns a video id before it has processed the file, and processing can still fail.
export async function getProcessing(accessToken: string, videoId: string): Promise<Processing> {
  const params = new URLSearchParams({ part: 'status', id: videoId });
  const res = await request(`${VIDEOS_URL}?${params}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw await apiError(res, 'Checking the video');
  const video = ((await res.json()) as { items?: { status: VideoStatus }[] }).items?.[0];
  // Deleted, or private on another channel than the one signed in now.
  if (!video) return { status: 'missing' };

  const { uploadStatus, failureReason, rejectionReason } = video.status;
  switch (uploadStatus) {
    case 'processed':
      return { status: 'processed' };
    case 'failed':
    case 'rejected':
    case 'deleted': {
      const reason = failureReason ?? rejectionReason;
      return {
        status: 'failed',
        error: `YouTube ${uploadStatus} it${reason ? ` (${reason})` : ''}.`,
      };
    }
    default:
      return { status: 'processing' };
  }
}
