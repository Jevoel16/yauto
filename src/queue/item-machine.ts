// Lifecycle of one queued video. The table is documented in docs/state-machines.md.
export type ItemState =
  | { status: 'queued' }
  | { status: 'uploading'; attempts: number }
  | { status: 'uploaded'; videoId: string }
  | { status: 'cleaned'; videoId: string }
  | { status: 'failed'; attempts: number; error: string };

export type ItemEvent =
  | { type: 'START_UPLOAD' }
  | { type: 'UPLOAD_OK'; videoId: string }
  | { type: 'UPLOAD_FAILED'; error: string }
  | { type: 'INTERRUPTED' }
  | { type: 'FILES_DELETED' }
  | { type: 'RESET' };

export const MAX_ATTEMPTS = 3;

export class InvalidTransitionError extends Error {
  override name = 'InvalidTransitionError';
}

export function transition(state: ItemState, event: ItemEvent): ItemState {
  switch (state.status) {
    case 'queued':
      if (event.type === 'START_UPLOAD') return { status: 'uploading', attempts: 1 };
      break;
    case 'failed':
      if (event.type === 'START_UPLOAD' && state.attempts < MAX_ATTEMPTS) {
        return { status: 'uploading', attempts: state.attempts + 1 };
      }
      // Run by hand after fixing the problem, to start the attempt count over.
      if (event.type === 'RESET') return { status: 'queued' };
      break;
    case 'uploading':
      if (event.type === 'UPLOAD_OK') return { status: 'uploaded', videoId: event.videoId };
      if (event.type === 'UPLOAD_FAILED') {
        return { status: 'failed', attempts: state.attempts, error: event.error };
      }
      // The process stopped mid-upload, e.g. the laptop went to sleep.
      if (event.type === 'INTERRUPTED') {
        return { status: 'failed', attempts: state.attempts, error: 'Upload was interrupted.' };
      }
      break;
    case 'uploaded':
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
