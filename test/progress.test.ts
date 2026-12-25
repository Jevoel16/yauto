import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatRequirement, tierProgress, tiersOn } from '../src/monetization/progress.ts';
import { sumReport } from '../src/youtube/analytics.ts';

const base = { subscribers: 0, watchHours365d: 0, shortsViews90d: 0, uploads90d: 0 };

test('ads tier is met with subscribers plus watch hours', () => {
  const p = tierProgress('ads', { ...base, subscribers: 1000, watchHours365d: 4000 });
  assert.equal(p.met, true);
});

test('ads tier is met with subscribers plus Shorts views', () => {
  const p = tierProgress('ads', { ...base, subscribers: 1200, shortsViews90d: 10_000_000 });
  assert.equal(p.met, true);
});

test('ads tier is not met without subscribers', () => {
  const p = tierProgress('ads', { ...base, subscribers: 999, watchHours365d: 9000 });
  assert.equal(p.met, false);
});

test('the 2027 ads tier needs twice the watch hours or Shorts views', () => {
  const metrics = { ...base, subscribers: 1000 };
  const met = (m: Partial<typeof base>) => tierProgress('ads2027', { ...metrics, ...m }).met;
  assert.equal(met({ watchHours365d: 7999 }), false);
  assert.equal(met({ watchHours365d: 8000 }), true);
  assert.equal(met({ shortsViews90d: 19_999_999 }), false);
  assert.equal(met({ shortsViews90d: 20_000_000 }), true);
});

test('the old ads tier goes away on 1 February 2027', () => {
  assert.deepEqual(tiersOn('2027-01-31'), {
    shown: ['fanFunding', 'ads', 'ads2027'],
    open: ['fanFunding', 'ads'],
  });
  assert.deepEqual(tiersOn('2027-02-01'), {
    shown: ['fanFunding', 'ads2027'],
    open: ['fanFunding', 'ads2027'],
  });
});

test('fan funding tier also needs 3 uploads in 90 days', () => {
  const metrics = { ...base, subscribers: 500, watchHours365d: 3000, uploads90d: 2 };
  assert.equal(tierProgress('fanFunding', metrics).met, false);
  assert.equal(tierProgress('fanFunding', { ...metrics, uploads90d: 3 }).met, true);
});

test('formats progress with a gap and caps the percent at 100', () => {
  assert.equal(
    formatRequirement({ name: 'Subscribers', current: 250, target: 1000, met: false }),
    'Subscribers: 250 / 1,000 (25%, 750 to go)',
  );
  assert.equal(
    formatRequirement({ name: 'Subscribers', current: 1500, target: 1000, met: true }),
    'Subscribers: 1,500 / 1,000 (100%, done)',
  );
});

test('sumReport splits Shorts views from long-form watch hours', () => {
  const result = sumReport([
    ['SHORTS', 5000, 600],
    ['VIDEO_ON_DEMAND', 300, 1200],
    ['LIVE_STREAM', 10, 60],
  ]);
  assert.deepEqual(result, { shortsViews: 5000, longFormHours: 21 });
});
