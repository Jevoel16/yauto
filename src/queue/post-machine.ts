// Lifecycle of one queued video on Facebook. The table is documented in docs/state-machines.md.
export type PostState =
  | { status: 'waiting' }
  | { status: 'sending'; attempts: number }
  // Facebook was asked to make it public. A reel already has an id here, a normal video doesn't.
  | { status: 'publishing'; attempts: number; videoId?: string }
  // The answer never came, so sending it again could post it twice.
  | { status: 'unsure'; videoId?: string }
  | { status: 'processing'; videoId: string }
  | { status: 'posted'; videoId: string }
  | { status: 'failed'; attempts: number; error: string }
  // Taken off the Page, or never meant to go there.
  | { status: 'removed' };

export type PostEvent =
  | { type: 'START' }
  | { type: 'PUBLISH'; videoId?: string }
  | { type: 'ACCEPTED'; videoId: string }
  | { type: 'NO_ANSWER' }
  | { type: 'FAILED'; error: string }
  | { type: 'POSTPONED'; error: string }
  | { type: 'CONFIRMED' }
  | { type: 'PROCESSING_FAILED'; error: string }
  | { type: 'REMOVE' }
  | { type: 'RESET' };

export const MAX_POST_ATTEMPTS = 3;

export class InvalidPostTransitionError extends Error {
  override name = 'InvalidPostTransitionError';
}

const withId = (videoId: string | undefined) => videoId !== undefined && { videoId };

export function postTransition(state: PostState, event: PostEvent): PostState {
  if (event.type === 'REMOVE' && canRemove(state)) return { status: 'removed' };
  switch (state.status) {
    case 'waiting':
      if (event.type === 'START') return { status: 'sending', attempts: 1 };
      break;
    case 'failed':
      if (event.type === 'START' && state.attempts < MAX_POST_ATTEMPTS) {
        return { status: 'sending', attempts: state.attempts + 1 };
      }
      if (event.type === 'RESET') return { status: 'waiting' };
      break;
    case 'sending':
    case 'publishing':
      if (event.type === 'FAILED') {
        return { status: 'failed', attempts: state.attempts, error: event.error };
      }
      // Signed out or limited: the attempt doesn't count.
      if (event.type === 'POSTPONED') {
        return { status: 'failed', attempts: state.attempts - 1, error: event.error };
      }
      if (state.status === 'sending') {
        if (event.type === 'PUBLISH') {
          return { status: 'publishing', attempts: state.attempts, ...withId(event.videoId) };
        }
        break;
      }
      if (event.type === 'ACCEPTED') return { status: 'processing', videoId: event.videoId };
      if (event.type === 'NO_ANSWER') return { status: 'unsure', ...withId(state.videoId) };
      break;
    case 'unsure':
      if (event.type === 'CONFIRMED' && state.videoId !== undefined) {
        return { status: 'posted', videoId: state.videoId };
      }
      // Run by hand, after checking that the Page doesn't have it.
      if (event.type === 'RESET') return { status: 'waiting' };
      break;
    case 'processing':
      if (event.type === 'CONFIRMED') return { status: 'posted', videoId: state.videoId };
      if (event.type === 'PROCESSING_FAILED') {
        return { status: 'failed', attempts: MAX_POST_ATTEMPTS, error: event.error };
      }
      break;
    case 'posted':
      break;
    case 'removed':
      if (event.type === 'RESET') return { status: 'waiting' };
      break;
  }
  throw new InvalidPostTransitionError(`Can't apply ${event.type} to a ${state.status} post.`);
}

export function canPost(state: PostState): boolean {
  switch (state.status) {
    case 'waiting':
      return true;
    case 'failed':
      return state.attempts < MAX_POST_ATTEMPTS;
    case 'sending':
    case 'publishing':
    case 'unsure':
    case 'processing':
    case 'posted':
    case 'removed':
      return false;
  }
}

// Not while it's being sent, and not when it may be live under an id we never got.
export function canRemove(state: PostState): boolean {
  switch (state.status) {
    case 'waiting':
    case 'failed':
    case 'processing':
    case 'posted':
      return true;
    case 'unsure':
      return state.videoId !== undefined;
    case 'sending':
    case 'publishing':
    case 'removed':
      return false;
  }
}
