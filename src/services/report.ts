import type { Config } from '../config.ts';
import { getAccessToken } from '../auth/oauth.ts';
import { AppError } from '../errors.ts';
import { MAX_ATTEMPTS, transition } from '../queue/item-machine.ts';
import { listItems, loadState, saveState, stateOf } from '../queue/queue.ts';
import { formatRequirement, tierProgress } from '../monetization/progress.ts';
import { fetchChannelMetrics } from '../youtube/analytics.ts';

type Log = (line: string) => void;

export async function showQueue(config: Config, log: Log): Promise<void> {
  const items = await listItems(config.queueDir);
  const state = await loadState(config.queueDir);
  if (items.length === 0) {
    log(`The queue is empty. Put videos and their .json files in ${config.queueDir}.`);
    return;
  }
  for (const item of items) {
    const s = stateOf(state, item.name);
    let line: string;
    switch (s.status) {
      case 'queued':
        line = item.metaPath ? 'waiting' : 'needs a .json metadata file';
        break;
      case 'uploading':
        line = 'interrupted, retries on the next run';
        break;
      case 'uploaded':
      case 'cleaned':
        line = `uploaded as https://youtu.be/${s.videoId}`;
        break;
      case 'failed':
        line =
          s.attempts < MAX_ATTEMPTS
            ? `failed ${s.attempts}x, retries next run: ${s.error}`
            : `failed ${s.attempts}x and is skipped: ${s.error} Fix it, then run: retry ${item.name}`;
        break;
    }
    log(`${item.name}: ${line}`);
  }
}

export async function retryItem(config: Config, name: string, log: Log): Promise<void> {
  const state = await loadState(config.queueDir);
  const current = stateOf(state, name);
  if (current.status !== 'failed') throw new AppError(`${name} is ${current.status}, not failed.`);
  state[name] = transition(current, { type: 'RESET' });
  await saveState(config.queueDir, state);
  log(`${name} is back in the queue.`);
}

export async function showProgress(config: Config, log: Log): Promise<void> {
  const metrics = await fetchChannelMetrics(await getAccessToken(config));
  for (const tier of ['fanFunding', 'ads'] as const) {
    const progress = tierProgress(tier, metrics);
    log(`\n${progress.label}: ${progress.met ? 'eligible to apply' : 'not yet'}`);
    for (const r of progress.required) log(`  ${formatRequirement(r)}`);
    log('  Plus one of:');
    for (const r of progress.eitherOf) log(`    ${formatRequirement(r)}`);
  }
  log('\nThese are estimates. YouTube Studio > Earn shows the official numbers.');
}
