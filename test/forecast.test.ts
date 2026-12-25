import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  describeOutlook,
  forecast,
  pickFocus,
  type DailyStats,
} from '../src/monetization/forecast.ts';
import { tierProgress, type Requirement } from '../src/monetization/progress.ts';
import { toDaily } from '../src/youtube/analytics.ts';

const TODAY = '2026-12-24';

function history(day: Partial<DailyStats>, length = 365): DailyStats[] {
  return Array.from({ length }, (_, i) => ({
    date: addDays(TODAY, i - length),
    views: 0,
    shortsViews: 0,
    watchHours: 0,
    subscribers: 0,
    ...day,
  }));
}

function need(key: Requirement['key'], current: number, target: number): Requirement {
  return { key, name: key, current, target, met: current >= target };
}

test('subscribers reach the target at the 28-day pace', () => {
  const o = forecast(need('subscribers', 400, 500), history({ subscribers: 2 }), TODAY);
  assert.deepEqual(o, { status: 'onPace', days: 50, date: '2027-02-12', perDay: 2 });
  assert.equal(describeOutlook('subscribers', o), 'Around 12 Feb 2027 at 2 a day');
});

test('subscribers that shrink or crawl have no date', () => {
  for (const perDay of [-1, 0, 0.01]) {
    const o = forecast(need('subscribers', 135, 500), history({ subscribers: perDay }), TODAY);
    assert.equal(o.status, 'tooSlow');
  }
  const o = forecast(need('subscribers', 135, 500), history({}), TODAY);
  assert.equal(
    describeOutlook('subscribers', o),
    'Not growing now, needs 1 a day to get there in a year',
  );
});

test('a rolling window counts what drops out of it', () => {
  // 90 days at 10 a day, then the pace doubles: each new day adds 20 and drops 10.
  const daily = [...history({ shortsViews: 10 }, 62), ...history({ shortsViews: 20 }, 28)];
  const current = 62 * 10 + 28 * 20;
  const o = forecast(need('shortsViews', current, current + 100), daily, TODAY);
  assert.equal(o.status === 'onPace' && o.days, 10);
});

test('a steady pace below the window target never gets there', () => {
  const o = forecast(need('shortsViews', 900, 3_000_000), history({ shortsViews: 10 }), TODAY);
  assert.equal(describeOutlook('shortsViews', o), '10 a day now, needs 33,333 a day for 90 days');
});

test('a short history does not break the window', () => {
  const o = forecast(need('watchHours', 28, 3000), history({ watchHours: 10 }, 3), TODAY);
  assert.equal(o.status, 'tooSlow');
});

const base = { subscribers: 0, watchHours365d: 0, shortsViews90d: 0, uploads90d: 3 };

test('focus: uploads first, then the slowest requirement on the quicker route', () => {
  const daily = history({ subscribers: 1, watchHours: 10 });
  const focusFor = (metrics: typeof base) =>
    pickFocus([tierProgress('fanFunding', metrics)], daily, TODAY)?.name;
  const metrics = { ...base, subscribers: 490, watchHours365d: 2900 };
  assert.equal(focusFor({ ...metrics, uploads90d: 1 }), 'Public uploads (90 days)');
  // 400 days of subscribers against watch hours that are nearly there.
  assert.equal(focusFor({ ...metrics, subscribers: 100 }), 'Subscribers');
  assert.equal(focusFor({ ...metrics, subscribers: 500 }), 'Public watch hours (365 days)');
});

test('focus: moves to the next tier, and is null when all are met', () => {
  const metrics = { ...base, subscribers: 600, watchHours365d: 4000 };
  const tiers = (m: typeof base) => [tierProgress('fanFunding', m), tierProgress('ads', m)];
  assert.equal(pickFocus(tiers(metrics), history({}), TODAY)?.tier, 'Ad revenue until 31 Jan 2027');
  assert.equal(pickFocus(tiers({ ...metrics, subscribers: 1000 }), history({}), TODAY), null);
});

test('toDaily fills quiet days and splits Shorts from watch hours', () => {
  const daily = toDaily(
    [
      ['2026-12-20', 30, 3, 1],
      ['2026-12-22', 50, 0, 2],
    ],
    [
      ['2026-12-20', 'SHORTS', 20, 40],
      ['2026-12-20', 'VIDEO_ON_DEMAND', 10, 120],
      ['2026-12-22', 'SHORTS', 50, 60],
    ],
    TODAY,
  );
  assert.equal(daily.length, 365);
  assert.deepEqual(daily.slice(-3), [
    { date: '2026-12-20', views: 30, shortsViews: 20, watchHours: 2, subscribers: 2 },
    { date: '2026-12-21', views: 0, shortsViews: 0, watchHours: 0, subscribers: 0 },
    { date: '2026-12-22', views: 50, shortsViews: 50, watchHours: 0, subscribers: -2 },
  ]);
});

test('toDaily works for a channel without any activity', () => {
  const daily = toDaily([], [], TODAY);
  assert.equal(daily.length, 365);
  assert.equal(daily.at(-1)?.date, '2026-12-21');
});
