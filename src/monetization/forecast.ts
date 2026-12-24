import type { Requirement, TierProgress } from './progress.ts';

export type DailyStats = {
  date: string;
  views: number;
  shortsViews: number;
  // Long-form only: Shorts watch time doesn't count toward the requirement.
  watchHours: number;
  // Gained minus lost.
  subscribers: number;
};

export type Outlook =
  | { status: 'met' }
  | { status: 'onPace'; days: number; date: string; perDay: number }
  | { status: 'tooSlow'; perDay: number; neededPerDay: number }
  | { status: 'needsUploads'; left: number };

export type Focus = { tier: string; name: string; outlook: string; tip: string };

const DAY_MS = 86_400_000;
// The last 4 full weeks, so one good weekend doesn't move the dates much.
const PACE_DAYS = 28;
const MAX_DAYS = 5 * 365;
const WINDOW = { watchHours: 365, shortsViews: 90, uploads: 90 };

const TIPS: Record<Requirement['key'], string> = {
  subscribers: 'Keep a series in the same world, so viewers have a reason to come back.',
  uploads: 'Queue a week of videos at a time and let the daily run send them.',
  watchHours: 'Only videos that aren’t Shorts count here, so make a longer story.',
  shortsViews: 'Cut Shorts from each story, and open on the problem instead of a title card.',
};

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);

function onPace(days: number, today: string, perDay: number): Outlook {
  return { status: 'onPace', days, date: addDays(today, days), perDay };
}

// Old days drop out of the window while new ones come in at the current pace.
function daysToFillWindow(
  history: number[],
  window: number,
  perDay: number,
  target: number,
): number | null {
  const recent = history.slice(-window);
  let kept = sum(recent);
  for (let day = 1; day <= window; day++) {
    kept -= recent[recent.length - window + day - 1] ?? 0;
    if (kept + perDay * day >= target) return day;
  }
  return null;
}

export function forecast(r: Requirement, daily: DailyStats[], today: string): Outlook {
  if (r.met) return { status: 'met' };
  if (r.key === 'uploads') return { status: 'needsUploads', left: r.target - r.current };

  const key = r.key;
  const history = daily.map((d) => d[key]);
  const perDay = sum(history.slice(-PACE_DAYS)) / PACE_DAYS;

  if (key === 'subscribers') {
    const left = r.target - r.current;
    const days = perDay > 0 ? Math.ceil(left / perDay) : Infinity;
    return days <= MAX_DAYS
      ? onPace(days, today, perDay)
      : { status: 'tooSlow', perDay, neededPerDay: left / 365 };
  }

  const days = daysToFillWindow(history, WINDOW[key], perDay, r.target);
  return days === null
    ? { status: 'tooSlow', perDay, neededPerDay: r.target / WINDOW[key] }
    : onPace(days, today, perDay);
}

function rate(n: number): string {
  if (n > 0 && n < 0.1) return 'under 0.1';
  return n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 1 : 0 });
}

function longDate(date: string): string {
  return new Date(date).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function describeOutlook(key: Requirement['key'], outlook: Outlook): string {
  switch (outlook.status) {
    case 'met':
      return 'Done';
    case 'onPace':
      return `Around ${longDate(outlook.date)} at ${rate(outlook.perDay)} a day`;
    case 'needsUploads':
      return `Upload ${outlook.left} more`;
    case 'tooSlow': {
      const now = outlook.perDay > 0 ? `${rate(outlook.perDay)} a day now` : 'Not growing now';
      const time = key === 'subscribers' ? 'to get there in a year' : `for ${WINDOW[key]} days`;
      return `${now}, needs ${rate(outlook.neededPerDay)} a day ${time}`;
    }
  }
}

type Candidate = { requirement: Requirement; outlook: Outlook };

const daysLeft = (c: Candidate) => (c.outlook.status === 'onPace' ? c.outlook.days : Infinity);
const share = (c: Candidate) => c.requirement.current / c.requirement.target;

function slowestFirst(a: Candidate, b: Candidate): number {
  if (daysLeft(a) !== daysLeft(b)) return daysLeft(b) - daysLeft(a);
  return share(a) - share(b);
}

// What holds back the next tier the most. Null once every tier is met.
export function pickFocus(tiers: TierProgress[], daily: DailyStats[], today: string): Focus | null {
  const tier = tiers.find((t) => !t.met);
  if (!tier) return null;
  const withOutlook = (requirement: Requirement): Candidate => ({
    requirement,
    outlook: forecast(requirement, daily, today),
  });

  const open = tier.required.filter((r) => !r.met).map(withOutlook);
  if (!tier.eitherOf.some((r) => r.met)) {
    // One of the two is enough, so only the quicker one can be the focus.
    open.push(tier.eitherOf.map(withOutlook).sort(slowestFirst)[1]!);
  }
  // Uploads come first: they're the one number I decide myself.
  const focus = open.find((c) => c.requirement.key === 'uploads') ?? open.sort(slowestFirst)[0]!;
  const { key, name } = focus.requirement;
  return { tier: tier.label, name, outlook: describeOutlook(key, focus.outlook), tip: TIPS[key] };
}
