import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMetadata } from '../src/queue/metadata.ts';

const now = new Date('2026-12-04T00:00:00Z');

test('fills in defaults for a minimal file', () => {
  const result = parseMetadata({ title: 'Top 10 fights of 2026' }, now);
  assert.deepEqual(result, {
    ok: true,
    value: {
      title: 'Top 10 fights of 2026',
      description: '',
      tags: [],
      categoryId: '1',
      privacy: 'public',
      madeForKids: false,
      facebook: true,
      language: 'en',
    },
  });
});

test('keeps publishAt and thumbnail when valid', () => {
  const result = parseMetadata(
    { title: 'Recap', publishAt: '2026-12-10T18:00:00+08:00', thumbnail: 'recap.png' },
    now,
  );
  assert.ok(result.ok);
  assert.equal(result.value.publishAt, '2026-12-10T10:00:00.000Z');
  assert.equal(result.value.thumbnail, 'recap.png');
});

test('rejects a missing title and a bad privacy value', () => {
  const result = parseMetadata({ privacy: 'secret' }, now);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors.length, 2);
});

test('rejects a title over 100 characters or with angle brackets', () => {
  assert.equal(parseMetadata({ title: 'x'.repeat(101) }, now).ok, false);
  assert.equal(parseMetadata({ title: '<b>hi</b>' }, now).ok, false);
});

test('rejects publishAt in the past', () => {
  assert.equal(parseMetadata({ title: 'a', publishAt: '2026-01-01T00:00:00Z' }, now).ok, false);
});

test('rejects a thumbnail path outside the queue folder', () => {
  assert.equal(parseMetadata({ title: 'a', thumbnail: '../secret.png' }, now).ok, false);
  assert.equal(parseMetadata({ title: 'a', thumbnail: 'thumb.gif' }, now).ok, false);
});

test('rejects tags over 500 characters in total', () => {
  const tags = Array.from({ length: 60 }, () => 'tentencharx');
  assert.equal(parseMetadata({ title: 'a', tags }, now).ok, false);
});

test('rejects unknown settings, so a misspelled privacy never goes out as public', () => {
  for (const extra of [{ privacyStatus: 'private' }, { publishat: '2026-12-10T18:00Z' }]) {
    const result = parseMetadata({ title: 'a', ...extra }, now);
    assert.ok(!result.ok && result.errors.join().includes(Object.keys(extra)[0]!));
  }
  assert.equal(parseMetadata({ title: 'a', privacy: null }, now).ok, false);
});

test('rejects a publishAt day that does not exist', () => {
  assert.equal(parseMetadata({ title: 'a', publishAt: '2027-02-30T18:00:00Z' }, now).ok, false);
  assert.equal(parseMetadata({ title: 'a', publishAt: '2028-02-29T18:00:00Z' }, now).ok, true);
});

test('rejects non-objects', () => {
  assert.equal(parseMetadata([], now).ok, false);
  assert.equal(parseMetadata(null, now).ok, false);
});

test('rejects publishAt without a time zone or with a privacy it would override', () => {
  for (const publishAt of ['2026-12-10T18:00', '2026-12-10', 'Dec 10 2026']) {
    const result = parseMetadata({ title: 'a', publishAt }, now);
    assert.ok(!result.ok && /time zone/.test(result.errors.join()));
  }
  for (const privacy of ['private', 'unlisted']) {
    const result = parseMetadata({ title: 'a', privacy, publishAt: '2026-12-10T18:00Z' }, now);
    assert.ok(!result.ok && result.errors.join().includes(privacy));
  }
});
