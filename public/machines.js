// The dashboard's two state machines. Documented in docs/state-machines.md.

export const LoadStatus = Object.freeze({
  LOADING: 'loading',
  READY: 'ready',
  EMPTY: 'empty',
  FAILED: 'failed',
});

// A panel that fetches its data: { status, data? , error? }.
export function loadTransition(state, event) {
  switch (state.status) {
    case LoadStatus.LOADING:
      if (event.type === 'LOADED') {
        return event.empty
          ? { status: LoadStatus.EMPTY }
          : { status: LoadStatus.READY, data: event.data };
      }
      if (event.type === 'FAILED') return { status: LoadStatus.FAILED, error: event.error };
      break;
    case LoadStatus.READY:
    case LoadStatus.EMPTY:
    case LoadStatus.FAILED:
      if (event.type === 'RELOAD') return { status: LoadStatus.LOADING };
      break;
  }
  throw new Error(`Can't apply ${event.type} to a panel that is ${state.status}.`);
}

export const ActionStatus = Object.freeze({
  IDLE: 'idle',
  SENDING: 'sending',
  DONE: 'done',
  FAILED: 'failed',
});

// Upload and retry share one machine, so only one change runs at a time.
export function actionTransition(state, event) {
  switch (state.status) {
    case ActionStatus.IDLE:
    case ActionStatus.DONE:
    case ActionStatus.FAILED:
      if (event.type === 'SEND') return { status: ActionStatus.SENDING, label: event.label };
      break;
    case ActionStatus.SENDING:
      if (event.type === 'DONE') return { status: ActionStatus.DONE, lines: event.lines };
      if (event.type === 'FAILED') return { status: ActionStatus.FAILED, error: event.error };
      break;
  }
  throw new Error(`Can't apply ${event.type} to an action that is ${state.status}.`);
}
