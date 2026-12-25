import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { loadState, saveState } from '../src/queue/queue.ts';
import { InvalidTransitionError } from '../src/queue/item-machine.ts';
import { deleteReleased, longProblem, runTopics, startNext } from '../src/services/topics.ts';
import { runFfmpeg } from '../src/shorts/cut.ts';
import { topicTransition, type TopicEvent, type TopicState } from '../src/topics/topic-machine.ts';
import {
  loadTopics,
  newTopics,
  nextLongName,
  nextQueueName,
  topicName,
} from '../src/topics/topics.ts';
import { wrongCue } from '../src/queue/subtitles.ts';
import { blockedReason } from '../docs/overnight/guard.ts';

const at = '2026-12-23T14:00:00.000Z';
const making: TopicState = { status: 'making', attempts: 1, startedAt: at };
const stopped = 'The run stopped before the video was finished.';

const allowed: [TopicState, TopicEvent, TopicState][] = [
  [{ status: 'waiting', attempts: 0 }, { type: 'START', at }, making],
  [
    { status: 'failed', attempts: 1, error: 'x', note: 'shorter' },
    { type: 'START', at },
    { status: 'making', attempts: 2, startedAt: at, note: 'shorter' },
  ],
  [making, { type: 'READY' }, { status: 'review' }],
  [making, { type: 'FAILED', error: 'x' }, { status: 'failed', attempts: 1, error: 'x' }],
  [making, { type: 'INTERRUPTED' }, { status: 'failed', attempts: 1, error: stopped }],
  [
    { status: 'review' },
    { type: 'REDO', note: 'slower' },
    { status: 'waiting', attempts: 0, note: 'slower' },
  ],
  [
    { status: 'failed', attempts: 3, error: 'x', note: 'old' },
    { type: 'REDO' },
    { status: 'waiting', attempts: 0, note: 'old' },
  ],
  [{ status: 'review' }, { type: 'APPROVE', video: '1.mp4' }, { status: 'queued', video: '1.mp4' }],
  [
    { status: 'queued', video: '1.mp4' },
    { type: 'RELEASED', videoId: 'v' },
    { status: 'released', video: '1.mp4', videoId: 'v' },
  ],
  [{ status: 'waiting', attempts: 0 }, { type: 'DROP' }, { status: 'dropped' }],
  [{ status: 'failed', attempts: 1, error: 'x' }, { type: 'DROP' }, { status: 'dropped' }],
  [{ status: 'review' }, { type: 'DROP' }, { status: 'dropped' }],
];

test('topics follow the documented transitions', () => {
  for (const [from, event, to] of allowed) assert.deepEqual(topicTransition(from, event), to);
});

test('a topic is only approved from review, and stops after 3 failures', () => {
  const rejected: [TopicState, TopicEvent][] = [
    [
      { status: 'waiting', attempts: 0 },
      { type: 'APPROVE', video: 'x' },
    ],
    [making, { type: 'APPROVE', video: 'x' }],
    [
      { status: 'failed', attempts: 1, error: 'x' },
      { type: 'APPROVE', video: 'x' },
    ],
    [
      { status: 'failed', attempts: 3, error: 'x' },
      { type: 'START', at },
    ],
    [{ status: 'queued', video: 'x' }, { type: 'REDO' }],
    [{ status: 'dropped' }, { type: 'START', at }],
    [
      { status: 'released', video: '1.mp4', videoId: 'v' },
      { type: 'START', at },
    ],
    [{ status: 'review' }, { type: 'RELEASED', videoId: 'v' }],
  ];
  for (const [from, event] of rejected) {
    assert.throws(() => topicTransition(from, event), InvalidTransitionError);
  }
});

test('reads one topic per line and skips blanks and repeats', () => {
  const { added: first, repeats } = newTopics(
    '\uFEFFWhy the sea is salty\r\n\r\nwhy the SEA is salty?, Taglish, 45 seconds\nFire',
    [],
  );
  assert.deepEqual(repeats, ['why the SEA is salty?, Taglish, 45 seconds']);
  assert.deepEqual(
    first.map((t) => [t.id, t.name]),
    [
      [1, 'topic-01-why-the-sea-is-salty'],
      [2, 'topic-02-fire'],
    ],
  );
  assert.deepEqual(newTopics('fire\nGold', first).added, [
    { id: 3, topic: 'Gold', name: 'topic-03-gold', state: { status: 'waiting', attempts: 0 } },
  ]);
});

test('names stay safe as folders', () => {
  assert.equal(topicName(4, '../Piña & "gold"?'), 'topic-04-pina-gold');
  assert.equal(topicName(5, '雨'), 'topic-05-video');
  assert.equal(
    topicName(6, 'Why the sea is salty, Taglish, 45 seconds'),
    'topic-06-why-the-sea-is-salty',
  );
  assert.equal(topicName(7, `why ${'very '.repeat(12)}long`), `topic-07-why${'-very'.repeat(9)}`);
  assert.equal(topicName(8, 'a'.repeat(80)).length, 9 + 50);
});

test('queue names continue after the highest number used', () => {
  assert.equal(nextQueueName(['001-a.mp4', '012-b.json', 'state.json'], 'topic-01-sea'), '013-sea');
  assert.equal(nextQueueName([], 'topic-10-sea'), '001-sea');
  const mixed = ['021-mayon.mp4', 'long-03-sky.mp4'];
  assert.equal(nextQueueName(mixed, 'topic-41-sea'), '022-sea');
  assert.equal(nextLongName(mixed, 'topic-42-deep'), 'long-04-deep');
});

async function setUp(topics: string, ...choices: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'yt-topics-'));
  const config = loadConfig({
    YT_CLIENT_ID: 'id',
    YT_CLIENT_SECRET: 'secret',
    QUEUE_DIR: join(dir, 'uploads'),
    TOPICS_DIR: join(dir, 'out'),
  });
  await writeFile(join(dir, 'list.txt'), topics);
  const lines: string[] = [];
  const run = (...args: string[]) => runTopics(config, args, (line) => lines.push(line));
  await run('add', join(dir, 'list.txt'), ...choices);
  const states = async () => (await loadTopics(config.topicsDir)).map((t) => t.state.status);
  return { config, lines, run, states };
}

async function finish(topicsDir: string, name: string, details: object) {
  const folder = join(topicsDir, name);
  await mkdir(folder, { recursive: true });
  for (const file of [`${name}.mp4`, `${name}.png`, 'story.md']) {
    await writeFile(join(folder, file), 'data');
  }
  await writeFile(join(folder, `${name}.json`), JSON.stringify(details));
  await writeFile(join(folder, `${name}.srt`), '1\n00:00:00,000 --> 00:00:01,000\nHi\n');
  // Clearly after START, whatever the disk rounds times to.
  const later = new Date(Date.now() + 5000);
  await utimes(join(folder, `${name}.mp4`), later, later);
}

test('a video reaches the queue only on approval, with the choices made then', async () => {
  const { config, run, states } = await setUp('Sea');
  await run('next');
  await finish(config.topicsDir, 'topic-01-sea', {
    title: 'The sea',
    thumbnail: 'topic-01-sea.png',
  });
  await assert.rejects(run('approve', '1', 'public', 'not-kids'), /not review/);
  await run('ready', '1');
  await assert.rejects(access(config.queueDir));
  await assert.rejects(run('approve', '1'), /Usage/);
  await assert.rejects(run('approve', '1', 'public'), /Usage/);

  await run('approve', '1', 'unlisted', 'not-kids');
  assert.deepEqual((await readdir(config.queueDir)).sort(), [
    '001-sea.json',
    '001-sea.mp4',
    '001-sea.png',
    '001-sea.srt',
  ]);
  assert.deepEqual(JSON.parse(await readFile(join(config.queueDir, '001-sea.json'), 'utf8')), {
    title: 'The sea',
    thumbnail: '001-sea.png',
    playlist: 'The Origin of Things',
    privacy: 'unlisted',
    madeForKids: false,
  });
  assert.deepEqual(await states(), ['queued', 'waiting']);
  await assert.rejects(run('approve', '1', 'public', 'kids'), /queued, not review/);
});

test('ready refuses missing files, choices that belong to the user, and an old render', async () => {
  const { config, run, states } = await setUp('Sea');
  await run('next');
  await assert.rejects(run('ready', '1'), /mp4 is missing[\s\S]*json is missing/);
  await finish(config.topicsDir, 'topic-01-sea', { title: 'Sea', privacy: 'public' });
  await assert.rejects(run('ready', '1'), /Remove privacy/);
  await finish(config.topicsDir, 'topic-01-sea', { title: 'Sea' });
  const old = new Date('2020-01-01');
  await utimes(join(config.topicsDir, 'topic-01-sea', 'topic-01-sea.mp4'), old, old);
  await assert.rejects(run('ready', '1'), /earlier try/);
  assert.deepEqual(await states(), ['making']);
});

test('next refuses a topic in progress, then recovers one from a run that died', async () => {
  const { config, lines, run, states } = await setUp('Sea\nFire');
  await run('next');
  await assert.rejects(run('next'), /still being made/);
  const muchLater = new Date(Date.now() + 4 * 60 * 60 * 1000);
  await startNext(config, (line) => lines.push(line), muchLater);
  assert.deepEqual(await states(), ['failed', 'making']);
  await run('fail', '2', 'no', 'voice');
  await run('next');
  assert.deepEqual(await states(), ['making', 'failed']);
});

test('a topic added with its choices still waits for approval, and its files go after the upload', async () => {
  const { config, run, states } = await setUp('Sea', 'public', 'not-kids');
  await run('next');
  await finish(config.topicsDir, 'topic-01-sea', { title: 'Sea' });
  await run('ready', '1');
  assert.deepEqual(await states(), ['review']);
  await assert.rejects(access(config.queueDir));
  await run('approve', '1');
  await run('drop', '2');
  assert.deepEqual(await states(), ['queued', 'dropped']);
  const details = JSON.parse(await readFile(join(config.queueDir, '001-sea.json'), 'utf8'));
  assert.deepEqual([details.privacy, details.madeForKids], ['public', false]);

  const folder = join(config.topicsDir, 'topic-01-sea');
  await saveState(config.queueDir, { '001-sea.mp4': { status: 'uploaded', videoId: 'v' } });
  await deleteReleased(config, () => {});
  assert.equal((await readdir(folder)).length, 5);

  await saveState(config.queueDir, { '001-sea.mp4': { status: 'cleaned', videoId: 'v' } });
  await deleteReleased(config, () => {});
  assert.deepEqual(await readdir(folder), ['story.md']);
  assert.deepEqual(await states(), ['released', 'dropped']);
  assert.equal((await loadState(config.queueDir))['001-sea.mp4']?.status, 'cleaned');
});

test('the Taglish version is made next, shares the number and keeps the English files until then', async () => {
  const { config, lines, run, states } = await setUp('Sea\nFire', 'public', 'not-kids');
  await run('next');
  await finish(config.topicsDir, 'topic-01-sea', { title: 'Sea' });
  await run('ready', '1');
  await run('approve', '1');
  assert.deepEqual(await states(), ['queued', 'waiting', 'waiting']);

  await run('next');
  assert.match(lines.at(-1)!, /^taglish of: .*topic-01-sea$/);
  await finish(config.topicsDir, 'topic-01-sea-taglish', { title: 'Dagat' });
  await assert.rejects(run('ready', '3'), /"language": "fil"/);
  await finish(config.topicsDir, 'topic-01-sea-taglish', { title: 'Dagat', language: 'fil' });

  await saveState(config.queueDir, { '001-sea.mp4': { status: 'cleaned', videoId: 'v' } });
  await deleteReleased(config, () => {});
  assert.equal((await readdir(join(config.topicsDir, 'topic-01-sea'))).length, 5);

  await run('ready', '3');
  await run('approve', '3');
  const saved = await readFile(join(config.queueDir, '001-sea-taglish.json'), 'utf8');
  assert.match(JSON.parse(saved).playlist, /Ang Pinagmulan ng mga Bagay/);
  await deleteReleased(config, () => {});
  assert.deepEqual(await readdir(join(config.topicsDir, 'topic-01-sea')), ['story.md']);
  assert.equal((await loadTopics(config.topicsDir)).length, 3);
});

test('a Taglish version waits for its English one', async () => {
  const { config, run } = await setUp('Sea', 'public', 'not-kids');
  await run('taglish', '1');
  await run('next');
  await finish(config.topicsDir, 'topic-01-sea-taglish', { title: 'Dagat', language: 'fil' });
  await run('ready', '2');
  await assert.rejects(run('approve', '2'), /Approve topic 1/);
});

test('a long video must be landscape and 8 to 15 minutes', () => {
  const wide = { width: 1920, height: 1080 };
  assert.equal(longProblem({ ...wide, seconds: 480 }), null);
  assert.equal(longProblem({ ...wide, seconds: 900 }), null);
  assert.match(longProblem({ ...wide, seconds: 170 })!, /8 to 15 minutes/);
  assert.match(longProblem({ ...wide, seconds: 901 })!, /8 to 15 minutes/);
  assert.match(longProblem({ width: 1080, height: 1920, seconds: 600 })!, /landscape/);
});

test('long topics have their own turn, their own numbers and no Taglish version by default', async () => {
  const { config, lines, run, states } = await setUp('Sea', 'public', 'not-kids');
  await run('next', 'long');
  assert.equal(lines.at(-1), 'No long topics waiting.');
  const list = join(config.topicsDir, '..', 'long.txt');
  await writeFile(list, 'The night sky');
  await run('add-long', list, 'public', 'not-kids');
  await run('next');
  assert.deepEqual(await states(), ['making', 'waiting']);
  await run('fail', '1', 'stopped');
  await run('next', 'long');
  assert.equal(lines.at(-1), 'long: landscape, 8 to 15 minutes');

  const name = 'topic-02-the-night-sky';
  const video = join(config.topicsDir, name, `${name}.mp4`);
  const render = async (seconds: number) => {
    await finish(config.topicsDir, name, { title: 'Sky' });
    const picture = `color=size=64x36:rate=1:duration=${seconds}`;
    await runFfmpeg(['-y', '-f', 'lavfi', '-i', picture, video]);
    const later = new Date(Date.now() + 5000);
    await utimes(video, later, later);
  };
  await render(60);
  await assert.rejects(run('ready', '2'), /8 to 15 minutes/);
  await render(480);
  await run('ready', '2');
  await run('approve', '2');
  assert.ok((await readdir(config.queueDir)).includes('long-01-the-night-sky.mp4'));
  assert.deepEqual(await states(), ['failed', 'queued']);
});

test('choices for a list must be complete', async () => {
  await assert.rejects(setUp('Sea', 'public'), /Usage/);
});

test('a redo passes on what to change', async () => {
  const { config, lines, run } = await setUp('Sea');
  await run('next');
  await finish(config.topicsDir, 'topic-01-sea', { title: 'Sea' });
  await run('ready', '1');
  await run('redo', '1', 'slower', 'ending');
  await run('next');
  assert.equal(lines.at(-1), 'change: slower ending');
});

test('next says so when nothing is left', async () => {
  const { lines, run } = await setUp('Sea');
  await run('drop', '1');
  await run('next');
  assert.equal(lines.at(-1), 'No topics waiting.');
});

test('the guard keeps the overnight agents away from the queue, yauto and git', () => {
  for (const command of [
    'cp a.mp4 queue/',
    'copy a.mp4 ..\\..\\..\\queue\\a.mp4',
    'npm run dev -- topics approve 1 public kids',
    'node src/cli.ts upload',
    'git push',
  ]) {
    assert.ok(blockedReason({ command }), command);
  }
  assert.ok(blockedReason({ file_path: 'C:\\x\\queue\\a.json' }));
  for (const input of [
    { command: 'videogen render sea.toml -o sea.mp4' },
    { command: 'cd /c/Users/Admin/Desktop/youtube-auto/video/out/topic-01-sea && python art.py' },
    { file_path: 'video/out/a/story.md', content: 'They stood in a queue.' },
  ]) {
    assert.equal(blockedReason(input), null);
  }
});

test('finds a subtitle that ends before it starts or is out of order', () => {
  const cue = (from: string, to: string) => `1\n00:00:${from} --> 00:00:${to}\nHi\n\n`;
  assert.equal(wrongCue(cue('01,000', '02,000') + cue('02,000', '03,500')), null);
  assert.match(wrongCue(cue('58,110', '58,000'))!, /58,110/);
  assert.match(wrongCue(cue('05,000', '06,000') + cue('04,000', '07,000'))!, /04,000/);
});
