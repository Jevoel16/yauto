import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCutArgs, checkFile, parseDuration, parseTime } from '../src/shorts/cut.ts';
import { shortFileName } from '../src/services/cut-short.ts';
import { AppError } from '../src/errors.ts';

test('parseTime reads seconds, m:ss and h:mm:ss', () => {
  assert.equal(parseTime('75'), 75);
  assert.equal(parseTime('1:15'), 75);
  assert.equal(parseTime('1:00:05'), 3605);
  assert.equal(parseTime('2.5'), 2.5);
});

test('parseTime rejects text that is not a time', () => {
  assert.throws(() => parseTime('abc'), AppError);
  assert.throws(() => parseTime('-5'), AppError);
  assert.throws(() => parseTime('0:90'), AppError);
});

test('parseDuration reads the length, and 0 when there is none', () => {
  assert.equal(parseDuration('  Duration: 00:01:05.20, start: 0'), 65.2);
  assert.equal(parseDuration('  Duration: N/A, bitrate: N/A'), 0);
});

test('buildCutArgs seeks, crops to 9:16 and sets the duration', () => {
  const args = buildCutArgs('in.mp4', 'out.mp4', 80, 125);
  assert.deepEqual(args.slice(0, 7), ['-y', '-ss', '80', '-i', 'in.mp4', '-t', '45']);
  assert.ok(args.includes('crop=ih*9/16:ih,scale=1080:1920,setsar=1'));
  assert.equal(args.at(-1), 'out.mp4');
});

test('buildCutArgs rejects an end before the start and clips over 3 minutes', () => {
  assert.throws(() => buildCutArgs('a', 'b', 10, 10), AppError);
  assert.throws(() => buildCutArgs('a', 'b', 0, 181), AppError);
});

test('shortFileName names the clip after its source and start time', () => {
  assert.equal(shortFileName('videos/ep1-review.mp4', 80), 'ep1-review-short-80s.mp4');
});

test('checkFile refuses a file with another hash', async () => {
  await assert.rejects(checkFile(import.meta.filename, 'abc'), /official build/);
});
