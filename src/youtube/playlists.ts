import { request } from '../http.ts';
import { apiError } from './api.ts';

const API = 'https://www.googleapis.com/youtube/v3';

type Page = { items?: { id: string; snippet?: { title?: string } }[]; nextPageToken?: string };

async function call<T>(token: string, path: string, action: string, body?: object): Promise<T> {
  const res = await request(`${API}/${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body && { 'Content-Type': 'application/json; charset=UTF-8' }),
    },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  if (!res.ok) throw await apiError(res, action);
  return (await res.json()) as T;
}

async function findPlaylist(token: string, title: string): Promise<string | null> {
  let page = '';
  do {
    const list = await call<Page>(
      token,
      `playlists?part=snippet&mine=true&maxResults=50${page && `&pageToken=${page}`}`,
      'Reading your playlists',
    );
    const found = list.items?.find((item) => item.snippet?.title === title);
    if (found) return found.id;
    page = list.nextPageToken ?? '';
  } while (page);
  return null;
}

// Adds a video to the channel's playlist with this title, and creates the playlist the first time.
export async function addToPlaylist(token: string, title: string, videoId: string): Promise<void> {
  let playlistId = await findPlaylist(token, title);
  if (playlistId === null) {
    const created = await call<{ id: string }>(
      token,
      'playlists?part=snippet,status',
      'Creating the playlist',
      { snippet: { title }, status: { privacyStatus: 'public' } },
    );
    playlistId = created.id;
  } else {
    // An earlier try may have added it before its answer was lost.
    const existing = await call<Page>(
      token,
      `playlistItems?part=id&playlistId=${playlistId}&videoId=${videoId}`,
      'Reading the playlist',
    );
    if (existing.items?.length) return;
  }
  await call(token, 'playlistItems?part=snippet', 'Adding the video to the playlist', {
    snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } },
  });
}
