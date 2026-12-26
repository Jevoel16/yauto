import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planReleases } from '../src/queue/releases.ts';

test('two English videos go out a day, and the Taglish ones follow after the last', () => {
  assert.deepEqual(
    planReleases([
      '004-moon-taglish.mp4',
      '004-moon.mp4',
      '005-lights-taglish.mp4',
      '005-lights.mp4',
      '006-waves-taglish.mp4',
      '006-waves.mp4',
      '007-sand-taglish.mp4',
      '007-sand.mp4',
    ]),
    [
      ['004-moon.mp4', '005-lights.mp4'],
      ['006-waves.mp4', '007-sand.mp4'],
      ['004-moon-taglish.mp4', '005-lights-taglish.mp4'],
      ['006-waves-taglish.mp4', '007-sand-taglish.mp4'],
    ],
  );
});

test('a Taglish video fills the day when one English video is left', () => {
  assert.deepEqual(planReleases(['004-moon-taglish.mp4', '005-sun-taglish.mp4', '006-sea.mp4']), [
    ['006-sea.mp4', '004-moon-taglish.mp4'],
    ['005-sun-taglish.mp4'],
  ]);
});

test('a long video goes out next to the first Shorts, and a second one a day later', () => {
  const longs = ['long-01-sky.mp4', 'long-02-deep.mp4'];
  assert.deepEqual(planReleases(['004-moon.mp4', '005-sun.mp4', ...longs]), [
    ['004-moon.mp4', '005-sun.mp4', 'long-01-sky.mp4'],
    ['long-02-deep.mp4'],
  ]);
  assert.deepEqual(planReleases(['long-02-deep.mp4']), [['long-02-deep.mp4']]);
});

test('an empty queue has no releases', () => {
  assert.deepEqual(planReleases([]), []);
});
