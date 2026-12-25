// YouTube Partner Program thresholds, checked 2026-12. Source:
// https://support.google.com/youtube/answer/72851
// The change for new applicants: https://support.google.com/youtube/answer/12843009
export const ADS_CHANGE_DATE = '2027-02-01';

export const TIERS = Object.freeze({
  ads: {
    label: 'Ad revenue until 31 Jan 2027',
    subscribers: 1000,
    watchHours: 4000,
    shortsViews: 10_000_000,
    uploads90d: 0,
  },
  ads2027: {
    label: 'Ad revenue from 1 Feb 2027',
    subscribers: 1000,
    watchHours: 8000,
    shortsViews: 20_000_000,
    uploads90d: 0,
  },
  fanFunding: {
    label: 'Memberships and Super Thanks',
    subscribers: 500,
    watchHours: 3000,
    shortsViews: 3_000_000,
    uploads90d: 3,
  },
});

export type TierKey = keyof typeof TIERS;

// The tiers to show on a day, and the ones open to apply for that day. Dates are YYYY-MM-DD.
export function tiersOn(today: string): { shown: TierKey[]; open: TierKey[] } {
  if (today >= ADS_CHANGE_DATE) {
    return { shown: ['fanFunding', 'ads2027'], open: ['fanFunding', 'ads2027'] };
  }
  return { shown: ['fanFunding', 'ads', 'ads2027'], open: ['fanFunding', 'ads'] };
}

export type ChannelMetrics = {
  subscribers: number;
  watchHours365d: number;
  shortsViews90d: number;
  uploads90d: number;
};

export type Requirement = {
  key: 'subscribers' | 'uploads' | 'watchHours' | 'shortsViews';
  name: string;
  current: number;
  target: number;
  met: boolean;
};

export type TierProgress = {
  label: string;
  met: boolean;
  required: Requirement[];
  // Either watch hours or Shorts views is enough, so these are alternatives.
  eitherOf: [Requirement, Requirement];
};

function requirement(
  key: Requirement['key'],
  name: string,
  current: number,
  target: number,
): Requirement {
  return { key, name, current, target, met: current >= target };
}

export function tierProgress(tier: TierKey, metrics: ChannelMetrics): TierProgress {
  const t = TIERS[tier];
  const required = [requirement('subscribers', 'Subscribers', metrics.subscribers, t.subscribers)];
  if (t.uploads90d > 0) {
    required.push(
      requirement('uploads', 'Public uploads (90 days)', metrics.uploads90d, t.uploads90d),
    );
  }
  const eitherOf: [Requirement, Requirement] = [
    requirement(
      'watchHours',
      'Public watch hours (365 days)',
      metrics.watchHours365d,
      t.watchHours,
    ),
    requirement('shortsViews', 'Shorts views (90 days)', metrics.shortsViews90d, t.shortsViews),
  ];
  const met = required.every((r) => r.met) && eitherOf.some((r) => r.met);
  return { label: t.label, met, required, eitherOf };
}

export function formatRequirement(r: Omit<Requirement, 'key'>): string {
  const percent = Math.min(100, Math.floor((r.current / r.target) * 100));
  const mark = r.met ? 'done' : `${(r.target - r.current).toLocaleString('en-US')} to go`;
  return `${r.name}: ${Math.floor(r.current).toLocaleString('en-US')} / ${r.target.toLocaleString('en-US')} (${percent}%, ${mark})`;
}
