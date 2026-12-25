import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../errors.ts';
import { replaceFile } from '../files.ts';
import type { Privacy } from '../queue/metadata.ts';
import type { TopicState } from './topic-machine.ts';

// What only the user can choose for a video.
export type Release = { privacy: Privacy; madeForKids: boolean };

// `name` is the topic's folder, and the name of every file in it.
// `release` holds choices made when the topic was added. The video still waits for approval.
export type Topic = {
  id: number;
  topic: string;
  name: string;
  release?: Release;
  // A landscape video of 8 to 15 minutes, made once a week.
  long?: true;
  // The topic this is the Taglish version of.
  taglishOf?: number;
  state: TopicState;
};

export const TOPICS_FILE = 'topics.json';

export async function loadTopics(topicsDir: string): Promise<Topic[]> {
  const path = join(topicsDir, TOPICS_FILE);
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Topic[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new AppError(`Couldn't read ${path}. It isn't valid JSON, so fix it by hand.`);
  }
}

export async function saveTopics(topicsDir: string, topics: Topic[]): Promise<void> {
  await replaceFile(join(topicsDir, TOPICS_FILE), JSON.stringify(topics, null, 2));
}

// Wishes after the first comma, like the length, stay out of the name.
function slugOf(topic: string): string {
  return topic
    .split(',')[0]!
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

export function topicName(id: number, topic: string): string {
  const slug = slugOf(topic)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^(.{0,50})(-.*|$)/, '$1')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');
  return `topic-${String(id).padStart(2, '0')}-${slug || 'video'}`;
}

// One topic per line. The list keeps every topic for good, so one that was ever on it is a repeat.
export function newTopics(
  text: string,
  topics: Topic[],
  release?: Release,
  long = false,
): { added: Topic[]; repeats: string[] } {
  const known = new Set(topics.map((t) => slugOf(t.topic)));
  let id = Math.max(0, ...topics.map((t) => t.id));
  const added: Topic[] = [];
  const repeats: string[] = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const topic = line.trim();
    if (!topic) continue;
    if (known.has(slugOf(topic))) {
      repeats.push(topic);
      continue;
    }
    known.add(slugOf(topic));
    id += 1;
    added.push({
      id,
      topic,
      name: topicName(id, topic),
      ...(release && { release }),
      ...(long && { long }),
      state: { status: 'waiting', attempts: 0 },
    });
  }
  return { added, repeats };
}

// The Taglish version of a topic, or null when it's on the list already.
export function taglishOf(parent: Topic, topics: Topic[], release?: Release): Topic | null {
  if (topics.some((t) => t.taglishOf === parent.id)) return null;
  return {
    id: Math.max(...topics.map((t) => t.id)) + 1,
    topic: `${parent.topic} (Taglish)`,
    name: `${parent.name}-taglish`,
    ...(release && { release }),
    ...(parent.long && { long: true }),
    taglishOf: parent.id,
    state: { status: 'waiting', attempts: 0 },
  };
}

// "007-the-sea.mp4" after "006-...". Names from cleaned videos count too, so none is used twice.
export function nextQueueName(used: string[], name: string): string {
  return `${nextNumber(used, /^(\d+)-/, 3)}-${name.replace(/^topic-\d+-/, '')}`;
}

// "long-02-the-sky" after "long-01-...". Long videos have their own numbers, see planReleases.
export function nextLongName(used: string[], name: string): string {
  return `long-${nextNumber(used, /^long-(\d+)-/, 2)}-${name.replace(/^topic-\d+-/, '')}`;
}

function nextNumber(used: string[], pattern: RegExp, digits: number): string {
  const highest = Math.max(0, ...used.map((n) => Number(pattern.exec(n)?.[1] ?? 0)));
  return String(highest + 1).padStart(digits, '0');
}
