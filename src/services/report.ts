import type { Config } from '../config.ts';
import { getAccessToken } from '../auth/oauth.ts';
import { AppError } from '../errors.ts';
import { MAX_ATTEMPTS, transition, type ItemState } from '../queue/item-machine.ts';
import { withQueueLock } from '../queue/lock.ts';
import {
  findReady,
  followRenames,
  listItems,
  loadState,
  saveState,
  stateOf,
  type QueueItem,
  type QueueState,
  type ReadyItem,
} from '../queue/queue.ts';
import { planReleases } from '../queue/releases.ts';
import {
  describeOutlook,
  forecast,
  pickFocus,
  type DailyStats,
  type Focus,
} from '../monetization/forecast.ts';
import {
  formatRequirement,
  tierProgress,
  tiersOn,
  type Requirement,
  type TierProgress,
} from '../monetization/progress.ts';
import { fetchChannelMetrics, fetchDailyStats } from '../youtube/analytics.ts';
import { describePosts } from './post-next.ts';

type Log = (line: string) => void;

export type QueueEntry = {
  name: string;
  hasMetadata: boolean;
  state: ItemState;
  // What to fix in the metadata file. The video is skipped until then.
  problem: string | null;
  // Days after the next run: 0 goes out on it, with the day's other videos. Null when it won't upload.
  slot: number | null;
};

// The session URL lets anyone finish that upload, so it never leaves the state file.
function withoutSession(state: ItemState): ItemState {
  const shown = { ...state };
  if ('session' in shown) delete shown.session;
  return shown;
}

export function toEntries(
  items: QueueItem[],
  state: QueueState,
  ready: ReadyItem[],
  problems: Map<string, string>,
): QueueEntry[] {
  const days = planReleases(ready.map((item) => item.name));
  // In release order, after the ones that won't upload.
  const order = days.flat();
  const sorted = items.toSorted((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  return sorted.map((item) => {
    const slot = days.findIndex((names) => names.includes(item.name));
    return {
      name: item.name,
      hasMetadata: item.metaPath !== null,
      state: withoutSession(stateOf(state, item)),
      problem: problems.get(item.name) ?? null,
      slot: slot === -1 ? null : slot,
    };
  });
}

export function describeItem(entry: QueueEntry): string {
  if (entry.problem) return `skipped until this is fixed: ${entry.problem}`;
  const s = entry.state;
  switch (s.status) {
    case 'queued':
      return entry.hasMetadata ? 'waiting' : 'needs a .json metadata file';
    case 'uploading':
      return s.attempts < MAX_ATTEMPTS
        ? 'uploading now, or interrupted and retried on the next run'
        : `uploading now, or interrupted on its last try. To try again, run: retry ${entry.name}`;
    case 'uploaded':
    case 'cleaned':
      return `uploaded as https://youtu.be/${s.videoId}`;
    case 'failed':
      if (s.attempts === 0) return `retries next run: ${s.error}`;
      return s.attempts < MAX_ATTEMPTS
        ? `failed ${s.attempts}x, retries next run: ${s.error}`
        : `failed ${s.attempts}x and is skipped: ${s.error} Fix it, then run: retry ${entry.name}`;
  }
}

// The next run starts by marking an unfinished upload as interrupted, so plan the order with that.
function asNextRun(state: QueueState): QueueState {
  return Object.fromEntries(
    Object.entries(state).map(([name, entry]) => [
      name,
      entry.status === 'uploading'
        ? { ...entry, ...transition(entry, { type: 'INTERRUPTED' }) }
        : entry,
    ]),
  );
}

export async function getQueue(config: Config): Promise<QueueEntry[]> {
  const items = await listItems(config.queueDir);
  const state = followRenames(items, await loadState(config.queueDir));
  const { ready, problems } = await findReady(items, asNextRun(state));
  return toEntries(items, state, ready, problems);
}

export async function showQueue(config: Config, log: Log): Promise<void> {
  const entries = await getQueue(config);
  if (entries.length === 0) {
    log(`The queue is empty. Put videos and their .json files in ${config.queueDir}.`);
    return;
  }
  const onFacebook = await describePosts(config);
  const items = await listItems(config.queueDir);
  for (const entry of entries) {
    log(`${entry.name}: ${describeItem(entry)}`);
    const item = items.find((i) => i.name === entry.name);
    if (onFacebook && item) log(`  Facebook: ${await onFacebook(item)}`);
  }
}

export function retryItem(config: Config, name: string, log: Log): Promise<void> {
  return withQueueLock(config.queueDir, () => resetItem(config, name, log));
}

async function resetItem(config: Config, name: string, log: Log): Promise<void> {
  const items = await listItems(config.queueDir);
  const item = items.find((i) => i.name === name);
  if (!item) throw new AppError(`There is no ${name} in the queue folder.`);
  const state = followRenames(items, await loadState(config.queueDir));
  let current = stateOf(state, item);
  // We hold the lock, so no other process can still be sending it.
  if (current.status === 'uploading') current = transition(current, { type: 'INTERRUPTED' });
  if (current.status !== 'failed') throw new AppError(`${name} is ${current.status}, not failed.`);
  state[name] = { ...transition(current, { type: 'RESET' }), file: item.file };
  await saveState(config.queueDir, state);
  log(`${name} is back in the queue.`);
}

export type OutlookRequirement = Requirement & { outlook: string };

export type Progress = {
  tiers: (Omit<TierProgress, 'required' | 'eitherOf'> & {
    required: OutlookRequirement[];
    eitherOf: OutlookRequirement[];
  })[];
  focus: Focus | null;
  daily: DailyStats[];
};

export async function getProgress(config: Config, now = new Date()): Promise<Progress> {
  const token = await getAccessToken(config);
  const [metrics, daily] = await Promise.all([
    fetchChannelMetrics(token, now),
    fetchDailyStats(token, now),
  ]);
  const today = now.toISOString().slice(0, 10);
  const { shown, open } = tiersOn(today);
  const tiers = shown.map((tier) => tierProgress(tier, metrics));
  const withOutlook = (r: Requirement) => ({
    ...r,
    outlook: describeOutlook(r.key, forecast(r, daily, today)),
  });
  return {
    tiers: tiers.map((t) => ({
      ...t,
      required: t.required.map(withOutlook),
      eitherOf: t.eitherOf.map(withOutlook),
    })),
    focus: pickFocus(
      open.map((tier) => tierProgress(tier, metrics)),
      daily,
      today,
    ),
    daily,
  };
}

export async function showProgress(config: Config, log: Log): Promise<void> {
  const { tiers, focus } = await getProgress(config);
  const show = (r: OutlookRequirement, indent: string) => {
    log(`${indent}${formatRequirement(r)}`);
    if (!r.met) log(`${indent}  ${r.outlook}`);
  };
  for (const progress of tiers) {
    log(`\n${progress.label}: ${progress.met ? 'eligible to apply' : 'not yet'}`);
    for (const r of progress.required) show(r, '  ');
    log('  Plus one of:');
    for (const r of progress.eitherOf) show(r, '    ');
  }
  if (focus) log(`\nFocus on next: ${focus.name}. ${focus.outlook}.\n  ${focus.tip}`);
  log('\nThese are estimates, based on the last 28 days.');
  log('YouTube Studio > Earn shows the official numbers.');
}
