import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from '../config.ts';
import { AppError, ConflictError } from '../errors.ts';
import { withQueueLock } from '../queue/lock.ts';
import { PRIVACY_VALUES, parseMetadata, type Privacy } from '../queue/metadata.ts';
import { loadState } from '../queue/queue.ts';
import { readSubtitles } from '../queue/subtitles.ts';
import {
  MAX_TOPIC_ATTEMPTS,
  canStart,
  topicTransition,
  type TopicEvent,
} from '../topics/topic-machine.ts';
import {
  loadTopics,
  newTopics,
  nextQueueName,
  saveTopics,
  type Release,
  type Topic,
} from '../topics/topics.ts';

type Log = (line: string) => void;

// No video should take this long, so one still "making" after it belongs to a run that died.
const STALE_MS = 3 * 60 * 60 * 1000;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

const USAGE = `Usage: topics [action]

  topics                     Show the list
  topics add <file> [<${PRIVACY_VALUES.join('|')}> <kids|not-kids>]
                             Add topics from a text file, one per line. The two
                             choices are kept for when a video is approved
  topics next                Start the next topic
  topics ready <id>          Mark a finished video as ready to watch
  topics fail <id> <reason>  Mark a topic that couldn't be made
  topics redo <id> [note]    Make it again, with what to change
  topics drop <id>           Leave it out for good
  topics approve <id> [<${PRIVACY_VALUES.join('|')}> <kids|not-kids>]
                             Copy a watched video to the upload queue. The choices
                             can be left out if the topic was added with them`;

export async function runTopics(config: Config, args: string[], log: Log): Promise<void> {
  const [action, target, ...rest] = args;
  const note = rest.join(' ').trim();
  switch (action) {
    case undefined:
      return showTopics(config, log);
    case 'add':
      if (!target) break;
      return addTopics(config, target, rest, log);
    case 'next':
      return startNext(config, log);
    case 'ready':
      return markReady(config, target, log);
    case 'fail':
      if (!note) break;
      return move(config, target, { type: 'FAILED', error: note }, log);
    case 'redo':
      return move(config, target, { type: 'REDO', ...(note && { note }) }, log);
    case 'drop':
      return move(config, target, { type: 'DROP' }, log);
    case 'approve':
      return approve(config, target, rest, log);
  }
  throw new AppError(USAGE);
}

// Every change goes through here, so two sessions can't overwrite each other or take the same topic.
function change(config: Config, edit: (topics: Topic[]) => Promise<void> | void): Promise<void> {
  return withQueueLock(
    config.topicsDir,
    async () => {
      const topics = await loadTopics(config.topicsDir);
      await edit(topics);
      await saveTopics(config.topicsDir, topics);
    },
    'Another session is changing the topic list. Try again in a moment.',
  );
}

function pick(topics: Topic[], id: string | undefined): Topic {
  const topic = topics.find((t) => String(t.id) === id);
  if (!topic) throw new AppError(`There is no topic ${id ?? ''}. Run "topics" to see the numbers.`);
  return topic;
}

function expect(topic: Topic, status: 'making' | 'review'): void {
  if (topic.state.status !== status) {
    throw new AppError(`Topic ${topic.id} is ${topic.state.status}, not ${status}.`);
  }
}

function describe({ state }: Topic): string {
  switch (state.status) {
    case 'waiting':
      return state.note ? `waiting, to change: ${state.note}` : 'waiting';
    case 'making':
      return `being made since ${new Date(state.startedAt).toLocaleString()}`;
    case 'review':
      return 'ready to watch';
    case 'failed':
      return state.attempts < MAX_TOPIC_ATTEMPTS
        ? `failed ${state.attempts}x, tried again on the next run: ${state.error}`
        : `failed ${state.attempts}x and is skipped: ${state.error}`;
    case 'queued':
      return `in the upload queue as ${state.video}`;
    case 'released':
      return `uploaded as https://youtu.be/${state.videoId}`;
    case 'dropped':
      return 'dropped';
  }
}

async function showTopics(config: Config, log: Log): Promise<void> {
  const topics = await loadTopics(config.topicsDir);
  if (topics.length === 0) return log('No topics yet. Add some with: topics add <file>');
  for (const topic of topics) {
    log(`${topic.id}. ${topic.topic}: ${describe(topic)}`);
    if (topic.state.status === 'review') {
      log(`   ${join(config.topicsDir, topic.name, `${topic.name}.mp4`)}`);
    }
  }
}

function parseRelease([privacy, audience]: string[]): Release {
  const chosen =
    PRIVACY_VALUES.includes(privacy as Privacy) && ['kids', 'not-kids'].includes(audience ?? '');
  if (!chosen) throw new AppError(USAGE);
  return { privacy: privacy as Privacy, madeForKids: audience === 'kids' };
}

async function addTopics(config: Config, file: string, choices: string[], log: Log): Promise<void> {
  const release = choices.length > 0 ? parseRelease(choices) : undefined;
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new AppError(`Couldn't read ${file}.`);
  }
  await change(config, (topics) => {
    const { added, repeats } = newTopics(text, topics, release);
    topics.push(...added);
    for (const topic of added) log(`Added ${topic.id}. ${topic.topic}`);
    for (const topic of repeats) log(`Skipped, it was on the list before: ${topic}`);
    if (added.length === 0) log('Nothing new to add.');
  });
}

export async function startNext(config: Config, log: Log, now = new Date()): Promise<void> {
  await change(config, (topics) => {
    for (const topic of topics) {
      if (topic.state.status !== 'making') continue;
      if (now.getTime() - Date.parse(topic.state.startedAt) < STALE_MS) {
        throw new ConflictError(
          `Topic ${topic.id} is still being made. If nothing is running, run: topics fail ${topic.id} stopped`,
        );
      }
      topic.state = topicTransition(topic.state, { type: 'INTERRUPTED' });
    }
    // New topics first, so one that keeps failing can't use up the night.
    const next =
      topics.find((t) => t.state.status === 'waiting') ?? topics.find((t) => canStart(t.state));
    if (!next) return log('No topics waiting.');
    next.state = topicTransition(next.state, { type: 'START', at: now.toISOString() });
    log(`id: ${next.id}`);
    log(`topic: ${next.topic}`);
    log(`folder: ${join(config.topicsDir, next.name)}`);
    log(`name: ${next.name}`);
    if ('note' in next.state) log(`change: ${next.state.note}`);
  });
}

async function move(
  config: Config,
  id: string | undefined,
  event: TopicEvent,
  log: Log,
): Promise<void> {
  await change(config, (topics) => {
    const topic = pick(topics, id);
    topic.state = topicTransition(topic.state, event);
    log(`${topic.id}. ${topic.topic}: ${describe(topic)}`);
  });
}

const sizeOf = async (path: string) => (await stat(path).catch(() => null))?.size ?? 0;

// What the agents must leave behind. Returns the details for YouTube.
async function checkFiles(folder: string, name: string): Promise<Record<string, unknown>> {
  const problems: string[] = [];
  for (const file of [`${name}.mp4`, `${name}.png`, 'story.md']) {
    if ((await sizeOf(join(folder, file))) === 0) problems.push(`${file} is missing or empty.`);
  }
  if ((await sizeOf(join(folder, `${name}.png`))) > MAX_THUMBNAIL_BYTES) {
    problems.push(`${name}.png is over 2 MB.`);
  }
  try {
    if ((await readSubtitles(join(folder, `${name}.mp4`))) === null) {
      problems.push(`${name}.srt is missing.`);
    }
  } catch (error) {
    problems.push((error as Error).message);
  }
  let details: Record<string, unknown> = {};
  try {
    const raw: unknown = JSON.parse(await readFile(join(folder, `${name}.json`), 'utf8'));
    const result = parseMetadata(raw);
    if (result.ok) details = raw as Record<string, unknown>;
    else problems.push(...result.errors);
  } catch {
    problems.push(`${name}.json is missing or isn't valid JSON.`);
  }
  for (const key of ['privacy', 'madeForKids', 'publishAt']) {
    if (key in details) problems.push(`Remove ${key} from ${name}.json. It's set on approval.`);
  }
  if (problems.length > 0) {
    throw new AppError(`${folder} isn't finished:\n- ${problems.join('\n- ')}`);
  }
  return details;
}

async function markReady(config: Config, id: string | undefined, log: Log): Promise<void> {
  await change(config, async (topics) => {
    const topic = pick(topics, id);
    expect(topic, 'making');
    const folder = join(config.topicsDir, topic.name);
    await checkFiles(folder, topic.name);
    // After a redo the old video is still in the folder.
    const { mtimeMs } = await stat(join(folder, `${topic.name}.mp4`));
    if (topic.state.status === 'making' && mtimeMs < Date.parse(topic.state.startedAt)) {
      throw new AppError(`${topic.name}.mp4 is from an earlier try. Render it again.`);
    }
    topic.state = topicTransition(topic.state, { type: 'READY' });
    log(`${topic.id}. ${topic.topic}: ${describe(topic)}`);
  });
}

async function approve(
  config: Config,
  id: string | undefined,
  choices: string[],
  log: Log,
): Promise<void> {
  await change(config, async (topics) => {
    const topic = pick(topics, id);
    expect(topic, 'review');
    const release = choices.length === 0 && topic.release ? topic.release : parseRelease(choices);
    await copyToQueue(config, topic, release);
    log(`${topic.id}. ${topic.topic}: ${describe(topic)}`);
  });
}

async function copyToQueue(config: Config, topic: Topic, release: Release): Promise<void> {
  const folder = join(config.topicsDir, topic.name);
  const details = await checkFiles(folder, topic.name);

  await mkdir(config.queueDir, { recursive: true });
  const used = [
    ...(await readdir(config.queueDir)),
    ...Object.keys(await loadState(config.queueDir)),
  ];
  const name = nextQueueName(used, topic.name);
  const to = (ext: string) => join(config.queueDir, `${name}.${ext}`);
  try {
    await copyFile(join(folder, `${topic.name}.png`), to('png'));
    await copyFile(join(folder, `${topic.name}.srt`), to('srt'));
    await writeFile(
      to('json'),
      JSON.stringify({ ...details, thumbnail: `${name}.png`, ...release }, null, 2),
    );
    // The video appears last and all at once, so an upload can't pick up half of it.
    await copyFile(join(folder, `${topic.name}.mp4`), to('mp4.tmp'));
    await rename(to('mp4.tmp'), to('mp4'));
  } catch (error) {
    await Promise.all(['png', 'srt', 'json', 'mp4.tmp'].map((ext) => rm(to(ext), { force: true })));
    throw error;
  }
  topic.state = topicTransition(topic.state, { type: 'APPROVE', video: `${name}.mp4` });
}

// Deletes what a video was made from, once the queue has deleted the video itself.
// The story stays (a few KB), so later stories don't repeat it.
export async function deleteReleased(config: Config, log: Log): Promise<void> {
  const uploads = await loadState(config.queueDir);
  const done = (topic: Topic) => {
    const upload = topic.state.status === 'queued' ? uploads[topic.state.video] : undefined;
    return upload?.status === 'cleaned' ? upload : undefined;
  };
  if (!(await loadTopics(config.topicsDir)).some(done)) return;

  await change(config, async (topics) => {
    for (const topic of topics) {
      const upload = done(topic);
      if (!upload) continue;
      const folder = join(config.topicsDir, topic.name);
      const files = /^topic-\d+-[a-z0-9-]+$/.test(topic.name)
        ? await readdir(folder).catch(() => [])
        : [];
      for (const file of files) {
        if (file !== 'story.md') await rm(join(folder, file), { recursive: true, force: true });
      }
      topic.state = topicTransition(topic.state, { type: 'RELEASED', videoId: upload.videoId });
      log(`Deleted the working files for ${topic.topic}.`);
    }
  });
}
