import type { Config } from '../config.ts';
import { getAccessToken } from '../auth/oauth.ts';
import { AppError } from '../errors.ts';
import { MAX_ATTEMPTS, canUpload, transition, type ItemState } from '../queue/item-machine.ts';
import { withQueueLock } from '../queue/lock.ts';
import {
  listItems,
  loadState,
  saveState,
  stateOf,
  type QueueItem,
  type QueueState,
} from '../queue/queue.ts';
import { formatRequirement, tierProgress, type TierProgress } from '../monetization/progress.ts';
import { fetchChannelMetrics } from '../youtube/analytics.ts';

type Log = (line: string) => void;

export type QueueEntry = {
  name: string;
  hasMetadata: boolean;
  state: ItemState;
  // Position in the upload order: 0 goes out on the next run. Null when it won't upload.
  slot: number | null;
};

export function toEntries(items: QueueItem[], state: QueueState): QueueEntry[] {
  let next = 0;
  return items.map((item) => {
    const s = stateOf(state, item.name);
    const hasMetadata = item.metaPath !== null;
    const slot = hasMetadata && canUpload(s) ? next++ : null;
    return { name: item.name, hasMetadata, state: s, slot };
  });
}

export function describeItem(entry: QueueEntry): string {
  const s = entry.state;
  switch (s.status) {
    case 'queued':
      return entry.hasMetadata ? 'waiting' : 'needs a .json metadata file';
    case 'uploading':
      return 'uploading now, or interrupted and retried on the next run';
    case 'uploaded':
    case 'cleaned':
      return `uploaded as https://youtu.be/${s.videoId}`;
    case 'failed':
      return s.attempts < MAX_ATTEMPTS
        ? `failed ${s.attempts}x, retries next run: ${s.error}`
        : `failed ${s.attempts}x and is skipped: ${s.error} Fix it, then run: retry ${entry.name}`;
  }
}

export async function getQueue(config: Config): Promise<QueueEntry[]> {
  const items = await listItems(config.queueDir);
  return toEntries(items, await loadState(config.queueDir));
}

export async function showQueue(config: Config, log: Log): Promise<void> {
  const entries = await getQueue(config);
  if (entries.length === 0) {
    log(`The queue is empty. Put videos and their .json files in ${config.queueDir}.`);
    return;
  }
  for (const entry of entries) log(`${entry.name}: ${describeItem(entry)}`);
}

export function retryItem(config: Config, name: string, log: Log): Promise<void> {
  return withQueueLock(config.queueDir, () => resetItem(config, name, log));
}

async function resetItem(config: Config, name: string, log: Log): Promise<void> {
  const state = await loadState(config.queueDir);
  const current = stateOf(state, name);
  if (current.status !== 'failed') throw new AppError(`${name} is ${current.status}, not failed.`);
  state[name] = transition(current, { type: 'RESET' });
  await saveState(config.queueDir, state);
  log(`${name} is back in the queue.`);
}

export async function getProgress(config: Config): Promise<TierProgress[]> {
  const metrics = await fetchChannelMetrics(await getAccessToken(config));
  return (['fanFunding', 'ads'] as const).map((tier) => tierProgress(tier, metrics));
}

export async function showProgress(config: Config, log: Log): Promise<void> {
  for (const progress of await getProgress(config)) {
    log(`\n${progress.label}: ${progress.met ? 'eligible to apply' : 'not yet'}`);
    for (const r of progress.required) log(`  ${formatRequirement(r)}`);
    log('  Plus one of:');
    for (const r of progress.eitherOf) log(`    ${formatRequirement(r)}`);
  }
  log('\nThese are estimates. YouTube Studio > Earn shows the official numbers.');
}
