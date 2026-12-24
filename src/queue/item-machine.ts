// Lifecycle of one queued video. The table is documented in docs/state-machines.md.
// A resumable upload YouTube has open for this video. The URL works like a password for that upload.
export type Session = { url: string; meta: string };

export type ItemState =
  | { status: 'queued'; session?: Session }
  | { status: 'uploading'; attempts: number; session?: Session }
  | {
      status: 'uploaded';
      videoId: string;
      thumbnailSet?: true;
      subtitlesSet?: true;
      playlistSet?: true;
    }
  | { status: 'cleaned'; videoId: string }
  | { status: 'failed'; attempts: number; error: string; session?: Session };

export type ItemEvent =
  | { type: 'START_UPLOAD' }
  | { type: 'SESSION_CHANGED'; session: Session | null }
  | { type: 'UPLOAD_OK'; videoId: string }
  | { type: 'UPLOAD_FAILED'; error: string }
  | { type: 'POSTPONED'; error: string }
  | { type: 'INTERRUPTED' }
  | { type: 'THUMBNAIL_SET' }
  | { type: 'SUBTITLES_SET' }
  | { type: 'PLAYLIST_SET' }
  | { type: 'PROCESSING_FAILED'; error: string }
  | { type: 'FILES_DELETED' }
  | { type: 'RESET' };

export const MAX_ATTEMPTS = 3;

export class InvalidTransitionError extends Error {
  override name = 'InvalidTransitionError';
}

// The session is kept through every retry, so the next try can ask YouTube what it already has.
const keepSession = (state: { session?: Session }) => state.session && { session: state.session };

export function transition(state: ItemState, event: ItemEvent): ItemState {
  switch (state.status) {
    case 'queued':
      if (event.type === 'START_UPLOAD') {
        return { status: 'uploading', attempts: 1, ...keepSession(state) };
      }
      break;
    case 'failed':
      if (event.type === 'START_UPLOAD' && state.attempts < MAX_ATTEMPTS) {
        return { status: 'uploading', attempts: state.attempts + 1, ...keepSession(state) };
      }
      // Run by hand after fixing the problem, to start the attempt count over.
      if (event.type === 'RESET') return { status: 'queued', ...keepSession(state) };
      break;
    case 'uploading':
      if (event.type === 'SESSION_CHANGED') {
        return {
          status: 'uploading',
          attempts: state.attempts,
          ...(event.session && { session: event.session }),
        };
      }
      // Out of quota or signed out: the attempt doesn't count.
      if (event.type === 'POSTPONED') {
        return {
          status: 'failed',
          attempts: state.attempts - 1,
          error: event.error,
          ...keepSession(state),
        };
      }
      if (event.type === 'UPLOAD_OK') return { status: 'uploaded', videoId: event.videoId };
      if (event.type === 'UPLOAD_FAILED') {
        return {
          status: 'failed',
          attempts: state.attempts,
          error: event.error,
          ...keepSession(state),
        };
      }
      // The process stopped mid-upload, e.g. the laptop went to sleep.
      if (event.type === 'INTERRUPTED') {
        return {
          status: 'failed',
          attempts: state.attempts,
          error: 'Upload was interrupted.',
          ...keepSession(state),
        };
      }
      break;
    case 'uploaded':
      if (event.type === 'THUMBNAIL_SET') return { ...state, thumbnailSet: true };
      if (event.type === 'SUBTITLES_SET') return { ...state, subtitlesSet: true };
      if (event.type === 'PLAYLIST_SET') return { ...state, playlistSet: true };
      // Out of attempts on purpose: sending the same file again would most likely fail the same way.
      if (event.type === 'PROCESSING_FAILED') {
        return { status: 'failed', attempts: MAX_ATTEMPTS, error: event.error };
      }
      if (event.type === 'FILES_DELETED') return { status: 'cleaned', videoId: state.videoId };
      break;
    case 'cleaned':
      break;
  }
  throw new InvalidTransitionError(`Can't apply ${event.type} to an item that is ${state.status}.`);
}

export function canUpload(state: ItemState): boolean {
  switch (state.status) {
    case 'queued':
      return true;
    case 'failed':
      return state.attempts < MAX_ATTEMPTS;
    case 'uploading':
    case 'uploaded':
    case 'cleaned':
      return false;
  }
}
