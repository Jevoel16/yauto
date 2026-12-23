import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../errors.ts';
import { replaceFile } from '../files.ts';
import type { TopicState } from './topic-machine.ts';

// `name` is the topic's folder, and the name of every file in it.
export type Topic = { id: number; topic: string; name: string; state: TopicState };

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
export function topicName(id: number, topic: string): string {
  const slug = topic
    .split(',')[0]!
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^(.{0,50})(-.*|$)/, '$1')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');
  return `topic-${String(id).padStart(2, '0')}-${slug || 'video'}`;
}

// One topic per line. Repeats are dropped, and so are ones already on the list.
export function newTopics(text: string, topics: Topic[]): Topic[] {
  const known = new Set(topics.map((t) => t.topic.toLowerCase()));
  let id = Math.max(0, ...topics.map((t) => t.id));
  const added: Topic[] = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const topic = line.trim();
    if (!topic || known.has(topic.toLowerCase())) continue;
    known.add(topic.toLowerCase());
    id += 1;
    added.push({
      id,
      topic,
      name: topicName(id, topic),
      state: { status: 'waiting', attempts: 0 },
    });
  }
  return added;
}

// "007-the-sea.mp4" after "006-...". Names from cleaned videos count too, so none is used twice.
export function nextQueueName(used: string[], name: string): string {
  const highest = Math.max(0, ...used.map((n) => Number(/^(\d+)-/.exec(n)?.[1] ?? 0)));
  return `${String(highest + 1).padStart(3, '0')}-${name.replace(/^topic-\d+-/, '')}`;
}
