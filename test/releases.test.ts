import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planReleases } from '../src/queue/releases.ts';

test('versions with the same number go out on the same day', () => {
  assert.deepEqual(planReleases(['3-sea-taglish.mp4', '003-sea.mp4', '004-moon.mp4'], []), [
    ['3-sea-taglish.mp4', '003-sea.mp4'],
    ['004-moon.mp4'],
  ]);
});

test('a version that missed its day joins the next one', () => {
  assert.deepEqual(
    planReleases(['002-boom-taglish.mp4', '003-sea.mp4', '004-moon.mp4'], ['002-boom.mp4']),
    [['003-sea.mp4', '002-boom-taglish.mp4'], ['004-moon.mp4']],
  );
  assert.deepEqual(planReleases(['002-boom-taglish.mp4'], ['002-boom.mp4']), [
    ['002-boom-taglish.mp4'],
  ]);
});

test('a long video goes out next to the first Shorts, and a second one a day later', () => {
  const longs = ['long-01-sky.mp4', 'long-02-deep.mp4'];
  assert.deepEqual(planReleases(['004-moon.mp4', '004-moon-taglish.mp4', ...longs], []), [
    ['004-moon.mp4', '004-moon-taglish.mp4', 'long-01-sky.mp4'],
    ['long-02-deep.mp4'],
  ]);
  assert.deepEqual(planReleases(['long-02-deep.mp4', '005-sun.mp4'], ['long-01-sky.mp4']), [
    ['005-sun.mp4', 'long-02-deep.mp4'],
  ]);
});

test('videos without a number go out one a day', () => {
  assert.deepEqual(planReleases(['a.mp4', 'b.mp4'], ['c.mp4']), [['a.mp4'], ['b.mp4']]);
  assert.deepEqual(planReleases([], ['c.mp4']), []);
});
