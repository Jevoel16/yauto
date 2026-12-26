import { openAsBlob } from 'node:fs';
import { basename, extname } from 'node:path';
import { AppError } from '../errors.ts';
import type { Language } from '../queue/subtitles.ts';
import type { FacebookLogin } from './auth.ts';
import { GRAPH_URL, GRAPH_VERSION, graph } from './graph.ts';

export type PostText = { title: string; description: string };

// Sends a reel's bytes. Nobody can see it until publishReel.
export async function sendReel(login: FacebookLogin, path: string): Promise<string> {
  const file = await openAsBlob(path);
  const { pageId, pageToken } = login;
  const { video_id, upload_url } = await graph<{ video_id: string; upload_url: string }>(
    'Starting the reel',
    `${GRAPH_URL}/${pageId}/video_reels`,
    pageToken,
    { method: 'POST', body: new URLSearchParams({ upload_phase: 'start' }) },
  );
  // The token goes to this address, so it has to be Facebook's.
  if (!video_id || URL.parse(upload_url)?.origin !== 'https://rupload.facebook.com') {
    throw new AppError('Facebook returned an unexpected upload address. Nothing was sent.');
  }
  await graph('Uploading the reel', upload_url, pageToken, {
    method: 'POST',
    headers: {
      offset: '0',
      file_size: String(file.size),
      'Content-Type': 'application/octet-stream',
    },
    body: file,
  });
  return video_id;
}

export async function publishReel(login: FacebookLogin, videoId: string, text: PostText) {
  const answer = await graph<{ success?: boolean }>(
    'Publishing the reel',
    `${GRAPH_URL}/${login.pageId}/video_reels`,
    login.pageToken,
    {
      method: 'POST',
      body: new URLSearchParams({
        upload_phase: 'finish',
        video_id: videoId,
        video_state: 'PUBLISHED',
        title: text.title,
        // Reels show only the description, so the title goes on its first line.
        description: [text.title, text.description].filter(Boolean).join('\n\n'),
      }),
    },
  );
  if (answer.success === false) throw new AppError('Facebook refused to publish the reel.');
}

const videosUrl = (login: FacebookLogin) =>
  `https://graph-video.facebook.com/${GRAPH_VERSION}/${login.pageId}/videos`;

type VideoSession = {
  upload_session_id?: string;
  video_id?: string;
  start_offset: string;
  end_offset: string;
};

// Sends a longer video in the pieces Facebook asks for. Nobody can see it until publishVideo.
// Meta's newer upload API isn't used: the Page can't publish the files it returns (error 100).
export async function sendVideo(
  login: FacebookLogin,
  path: string,
): Promise<{ videoId: string; sessionId: string }> {
  if (extname(path).toLowerCase() !== '.mp4') {
    throw new AppError('Facebook only takes .mp4 files here. Convert the video first.');
  }
  const file = await openAsBlob(path);
  let part = await graph<VideoSession>('Starting the video', videosUrl(login), login.pageToken, {
    method: 'POST',
    body: new URLSearchParams({ upload_phase: 'start', file_size: String(file.size) }),
  });
  const { video_id: videoId, upload_session_id: sessionId } = part;
  if (!videoId || !sessionId) throw new AppError('Facebook started no upload. Nothing was sent.');
  while (part.start_offset !== part.end_offset) {
    const from = Number(part.start_offset);
    const form = new FormData();
    form.set('upload_phase', 'transfer');
    form.set('upload_session_id', sessionId);
    form.set('start_offset', part.start_offset);
    form.set('video_file_chunk', file.slice(from, Number(part.end_offset)), basename(path));
    part = await graph<VideoSession>('Uploading the video', videosUrl(login), login.pageToken, {
      method: 'POST',
      body: form,
    });
    // Without this, a repeated answer would send the same piece forever.
    if (!(Number(part.start_offset) > from)) {
      throw new AppError('Facebook stopped taking the video halfway. Nothing was published.');
    }
  }
  return { videoId, sessionId };
}

export async function publishVideo(
  login: FacebookLogin,
  sessionId: string,
  text: PostText,
): Promise<void> {
  const answer = await graph<{ success?: boolean }>(
    'Publishing the video',
    videosUrl(login),
    login.pageToken,
    {
      method: 'POST',
      body: new URLSearchParams({
        upload_phase: 'finish',
        upload_session_id: sessionId,
        title: text.title,
        description: text.description,
      }),
    },
  );
  if (answer.success === false) throw new AppError('Facebook refused to publish the video.');
}

// Facebook calls Filipino "tl_PH".
const LOCALES: Record<Language, string> = { en: 'en_US', fil: 'tl_PH' };

export async function addFacebookSubtitles(
  login: FacebookLogin,
  videoId: string,
  srt: string,
  language: Language,
): Promise<void> {
  const locale = LOCALES[language];
  const form = new FormData();
  form.set('default_locale', locale);
  // Facebook reads the language from the file name.
  form.set('captions_file', new Blob([srt]), `subtitles.${locale}.srt`);
  const answer = await graph<{ success?: boolean }>(
    'Adding the subtitles',
    `${GRAPH_URL}/${encodeURIComponent(videoId)}/captions`,
    login.pageToken,
    { method: 'POST', body: form },
  );
  if (answer.success === false) throw new AppError('Facebook refused the subtitles.');
}

export type PageVideo = { id: string; title: string; createdAt: string };

type VideoList = {
  data?: { id: string; title?: string; description?: string; created_time?: string }[];
};

// Everything on the Page, posted by Yauto or by hand. Reels and normal videos are separate lists.
export async function listPageVideos(login: FacebookLogin): Promise<PageVideo[]> {
  const found = new Map<string, PageVideo>();
  for (const edge of ['videos', 'video_reels']) {
    const { data = [] } = await graph<VideoList>(
      'Listing the videos',
      `${GRAPH_URL}/${login.pageId}/${edge}?fields=id,title,description,created_time&limit=100`,
      login.pageToken,
    );
    for (const { id, title, description, created_time } of data) {
      const name = title || description?.split('\n')[0] || 'no title';
      found.set(id, { id, title: name, createdAt: created_time ?? '' });
    }
  }
  return [...found.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

// Permanent: Facebook has no way to bring a deleted video back.
export async function deletePost(login: FacebookLogin, videoId: string): Promise<void> {
  const answer = await graph<{ success?: boolean }>(
    'Deleting the post',
    `${GRAPH_URL}/${encodeURIComponent(videoId)}`,
    login.pageToken,
    { method: 'DELETE' },
  );
  if (answer.success !== true) throw new AppError('Facebook refused to delete the post.');
}

type Phase = { status?: string; publish_status?: string; error?: { message?: string } };
type VideoStatus = { video_status?: string; processing_phase?: Phase; publishing_phase?: Phase };

export type PostCheck =
  | { status: 'published' }
  | { status: 'processing' }
  | { status: 'unknown' }
  | { status: 'failed'; error: string };

export function readStatus(status: VideoStatus | undefined): PostCheck {
  if (!status?.video_status) return { status: 'unknown' };
  const { video_status, processing_phase, publishing_phase } = status;
  const broken = [processing_phase, publishing_phase].find((phase) => phase?.status === 'error');
  if (broken || ['error', 'upload_failed', 'expired'].includes(video_status)) {
    const reason = broken?.error?.message ?? video_status;
    return { status: 'failed', error: `Facebook couldn't process it (${reason}).` };
  }
  // Meta's docs spell it both "complete" and "completed".
  const live =
    publishing_phase?.publish_status === 'published' ||
    ['complete', 'completed'].includes(publishing_phase?.status ?? '') ||
    // A normal video may have no publishing phase. For a reel "ready" only means ready to publish.
    (video_status === 'ready' && !publishing_phase);
  return { status: live ? 'published' : 'processing' };
}

export async function checkPost(login: FacebookLogin, videoId: string): Promise<PostCheck> {
  const { status } = await graph<{ status?: VideoStatus }>(
    'Checking the post',
    `${GRAPH_URL}/${encodeURIComponent(videoId)}?fields=status`,
    login.pageToken,
  );
  return readStatus(status);
}
