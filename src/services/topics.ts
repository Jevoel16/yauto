import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, parse } from 'node:path';
import type { Config } from '../config.ts';
import { AppError, ConflictError } from '../errors.ts';
import { readInfo, type VideoInfo } from '../facebook/format.ts';
import { withQueueLock } from '../queue/lock.ts';
import { PRIVACY_VALUES, parseMetadata, type Privacy } from '../queue/metadata.ts';
import { loadState } from '../queue/queue.ts';
import { readSubtitles, wrongCue } from '../queue/subtitles.ts';
import {
  MAX_TOPIC_ATTEMPTS,
  canStart,
  topicTransition,
  type TopicEvent,
} from '../topics/topic-machine.ts';
import {
  loadTopics,
  newTopics,
  nextLongName,
  nextQueueName,
  saveTopics,
  taglishOf,
  type Release,
  type Topic,
} from '../topics/topics.ts';

type Log = (line: string) => void;

// No video should take this long, so one still "making" after it belongs to a run that died.
const STALE_MS = 3 * 60 * 60 * 1000;
const LONG_STALE_MS = 12 * 60 * 60 * 1000;
// Over 3 minutes a video stops being a Short. YouTube refuses more than 15 on an unverified channel.
const LONG_SECONDS = { min: 8 * 60, max: 15 * 60 };
// Both hold the series name, so a search for it finds either.
const PLAYLISTS = {
  en: 'The Origin of Things',
  fil: 'Ang Pinagmulan ng mga Bagay (The Origin of Things, Tagalog)',
};
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

const USAGE = `Usage: topics [action]

  topics                     Show the list
  topics add <file> [<${PRIVACY_VALUES.join('|')}> <kids|not-kids>]
                             Add topics from a text file, one per line. The two
                             choices are kept for when a video is approved
  topics add-long <file> [<${PRIVACY_VALUES.join('|')}> <kids|not-kids>]
                             The same, for landscape videos of 8 to 15 minutes
  topics taglish <id> ...    Add the Taglish version of topics. Approving a topic
                             does this by itself, except for a long one
  topics next [long]         Start the next topic, or the next long one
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
    case 'add-long':
      if (!target) break;
      return addTopics(config, target, rest, log, true);
    case 'taglish':
      if (!target) break;
      return addTaglish(config, [target, ...rest], log);
    case 'next':
      if (target !== undefined && target !== 'long') break;
      return startNext(config, log, new Date(), target === 'long');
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
    log(`${topic.id}. ${topic.topic}${topic.long ? ' [long]' : ''}: ${describe(topic)}`);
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

async function addTopics(
  config: Config,
  file: string,
  choices: string[],
  log: Log,
  long = false,
): Promise<void> {
  const release = choices.length > 0 ? parseRelease(choices) : undefined;
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new AppError(`Couldn't read ${file}.`);
  }
  await change(config, (topics) => {
    const { added, repeats } = newTopics(text, topics, release, long);
    topics.push(...added);
    for (const topic of added) log(`Added ${topic.id}. ${topic.topic}`);
    for (const topic of repeats) log(`Skipped, it was on the list before: ${topic}`);
    if (added.length === 0) log('Nothing new to add.');
  });
}

async function addTaglish(config: Config, ids: string[], log: Log): Promise<void> {
  await change(config, (topics) => {
    for (const id of ids) {
      const parent = pick(topics, id);
      if (parent.taglishOf !== undefined) throw new AppError(`Topic ${id} is Taglish already.`);
      const added = taglishOf(parent, topics, parent.release);
      if (added) topics.push(added);
      log(added ? `Added ${added.id}. ${added.topic}` : `Topic ${id} has a Taglish version.`);
    }
  });
}

export async function startNext(
  config: Config,
  log: Log,
  now = new Date(),
  long = false,
): Promise<void> {
  await change(config, (topics) => {
    for (const topic of topics) {
      if (topic.state.status !== 'making') continue;
      const limit = topic.long ? LONG_STALE_MS : STALE_MS;
      if (now.getTime() - Date.parse(topic.state.startedAt) < limit) {
        throw new ConflictError(
          `Topic ${topic.id} is still being made. If nothing is running, run: topics fail ${topic.id} stopped`,
        );
      }
      topic.state = topicTransition(topic.state, { type: 'INTERRUPTED' });
    }
    // New topics first, so one that keeps failing can't use up the night.
    // Taglish before those, so every story is finished in both languages before a new one starts.
    const wanted = topics.filter((t) => (t.long ?? false) === long);
    const waiting = wanted.filter((t) => t.state.status === 'waiting');
    const next =
      waiting.find((t) => t.taglishOf !== undefined) ??
      waiting[0] ??
      wanted.find((t) => canStart(t.state));
    if (!next) return log(long ? 'No long topics waiting.' : 'No topics waiting.');
    next.state = topicTransition(next.state, { type: 'START', at: now.toISOString() });
    log(`id: ${next.id}`);
    log(`topic: ${next.topic}`);
    log(`folder: ${join(config.topicsDir, next.name)}`);
    log(`name: ${next.name}`);
    if (next.long) log('long: landscape, 8 to 15 minutes');
    const english = topics.find((t) => t.id === next.taglishOf);
    if (english) log(`taglish of: ${join(config.topicsDir, english.name)}`);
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

export function longProblem({ seconds, width, height }: VideoInfo): string | null {
  if (width <= height) return 'A long video must be landscape.';
  if (seconds < LONG_SECONDS.min || seconds > LONG_SECONDS.max) {
    return `A long video must be 8 to 15 minutes. This one is ${(seconds / 60).toFixed(1)}.`;
  }
  return null;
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
    const srt = await readSubtitles(join(folder, `${name}.mp4`));
    const wrong = srt && wrongCue(srt);
    if (srt === null) problems.push(`${name}.srt is missing.`);
    if (wrong) problems.push(`${name}.srt has a wrong time: ${wrong}`);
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
  for (const key of ['privacy', 'madeForKids', 'publishAt', 'playlist']) {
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
    const { language } = await checkFiles(folder, topic.name);
    if (topic.taglishOf !== undefined && language !== 'fil') {
      throw new AppError(`Set "language": "fil" in ${topic.name}.json.`);
    }
    if (topic.long) {
      const problem = longProblem(await readInfo(join(folder, `${topic.name}.mp4`)));
      if (problem) throw new AppError(problem);
    }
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
    await copyToQueue(config, topic, topics, release);
    log(`${topic.id}. ${topic.topic}: ${describe(topic)}`);
    // A long Taglish version is only made when I ask for it with "topics taglish".
    if (topic.taglishOf !== undefined || topic.long) return;
    const taglish = taglishOf(topic, topics, release);
    if (taglish) {
      topics.push(taglish);
      log(`Added ${taglish.id}. ${taglish.topic}`);
    }
  });
}

// Both versions share a number, so it's clear which videos belong together.
function queueName(topic: Topic, topics: Topic[], used: string[]): string {
  if (topic.taglishOf === undefined) {
    return topic.long ? nextLongName(used, topic.name) : nextQueueName(used, topic.name);
  }
  const english = pick(topics, String(topic.taglishOf));
  if (english.state.status !== 'queued' && english.state.status !== 'released') {
    throw new AppError(`Approve topic ${english.id}, the English version, first.`);
  }
  return `${parse(english.state.video).name}-taglish`;
}

async function copyToQueue(
  config: Config,
  topic: Topic,
  topics: Topic[],
  release: Release,
): Promise<void> {
  const folder = join(config.topicsDir, topic.name);
  const details = await checkFiles(folder, topic.name);

  await mkdir(config.queueDir, { recursive: true });
  const used = [
    ...(await readdir(config.queueDir)),
    ...Object.keys(await loadState(config.queueDir)),
  ];
  const name = queueName(topic, topics, used);
  const playlist = details.language === 'fil' ? PLAYLISTS.fil : PLAYLISTS.en;
  const to = (ext: string) => join(config.queueDir, `${name}.${ext}`);
  try {
    await copyFile(join(folder, `${topic.name}.png`), to('png'));
    await copyFile(join(folder, `${topic.name}.srt`), to('srt'));
    await writeFile(
      to('json'),
      JSON.stringify({ ...details, thumbnail: `${name}.png`, playlist, ...release }, null, 2),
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
// An English video keeps its files until its Taglish version, made from them, is finished.
export async function deleteReleased(config: Config, log: Log): Promise<void> {
  const uploads = await loadState(config.queueDir);
  const done = (topic: Topic, topics: Topic[]) => {
    const taglish = topics.find((t) => t.taglishOf === topic.id);
    if (taglish && !['queued', 'released', 'dropped'].includes(taglish.state.status)) return;
    const upload = topic.state.status === 'queued' ? uploads[topic.state.video] : undefined;
    return upload?.status === 'cleaned' ? upload : undefined;
  };
  const saved = await loadTopics(config.topicsDir);
  if (!saved.some((topic) => done(topic, saved))) return;

  await change(config, async (topics) => {
    for (const topic of topics) {
      const upload = done(topic, topics);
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
