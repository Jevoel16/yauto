// Lifecycle of one topic in the overnight run. The table is documented in docs/state-machines.md.
import { InvalidTransitionError } from '../queue/item-machine.ts';

export type TopicState =
  | { status: 'waiting'; attempts: number; note?: string }
  | { status: 'making'; attempts: number; startedAt: string; note?: string }
  | { status: 'review' }
  | { status: 'failed'; attempts: number; error: string; note?: string }
  | { status: 'queued'; video: string }
  | { status: 'released'; video: string; videoId: string }
  | { status: 'dropped' };

export type TopicEvent =
  | { type: 'START'; at: string }
  | { type: 'READY' }
  | { type: 'FAILED'; error: string }
  | { type: 'INTERRUPTED' }
  | { type: 'REDO'; note?: string }
  | { type: 'APPROVE'; video: string }
  | { type: 'RELEASED'; videoId: string }
  | { type: 'DROP' };

export const MAX_TOPIC_ATTEMPTS = 3;

const keepNote = (state: { note?: string }) => state.note !== undefined && { note: state.note };

export function canStart(state: TopicState): boolean {
  switch (state.status) {
    case 'waiting':
      return true;
    case 'failed':
      return state.attempts < MAX_TOPIC_ATTEMPTS;
    case 'making':
    case 'review':
    case 'queued':
    case 'released':
    case 'dropped':
      return false;
  }
}

export function topicTransition(state: TopicState, event: TopicEvent): TopicState {
  switch (state.status) {
    case 'waiting':
    case 'failed':
      if (event.type === 'START' && canStart(state)) {
        return {
          status: 'making',
          attempts: state.attempts + 1,
          startedAt: event.at,
          ...keepNote(state),
        };
      }
      if (event.type === 'REDO' && state.status === 'failed') {
        return { status: 'waiting', attempts: 0, ...keepNote({ ...state, ...keepNote(event) }) };
      }
      if (event.type === 'DROP') return { status: 'dropped' };
      break;
    case 'making':
      if (event.type === 'READY') return { status: 'review' };
      if (event.type === 'FAILED') {
        return {
          status: 'failed',
          attempts: state.attempts,
          error: event.error,
          ...keepNote(state),
        };
      }
      // The session stopped: a usage limit, a closed app or a power cut.
      if (event.type === 'INTERRUPTED') {
        return {
          status: 'failed',
          attempts: state.attempts,
          error: 'The run stopped before the video was finished.',
          ...keepNote(state),
        };
      }
      break;
    case 'review':
      if (event.type === 'APPROVE') return { status: 'queued', video: event.video };
      if (event.type === 'REDO') return { status: 'waiting', attempts: 0, ...keepNote(event) };
      if (event.type === 'DROP') return { status: 'dropped' };
      break;
    case 'queued':
      if (event.type === 'RELEASED') {
        return { status: 'released', video: state.video, videoId: event.videoId };
      }
      break;
    case 'released':
    case 'dropped':
      break;
  }
  throw new InvalidTransitionError(`Can't apply ${event.type} to a topic that is ${state.status}.`);
}
