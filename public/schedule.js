const DAY_MS = 86_400_000;

// One video goes out per daily run, together with its other versions, so slot n is n days after the next run (assumed today).
export function dayLabel(slot, today = new Date()) {
  if (slot === 0) return 'Today';
  if (slot === 1) return 'Tomorrow';
  return new Date(today.getTime() + slot * DAY_MS).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

export function percent(current, target) {
  if (target <= 0) return 100;
  return Math.max(0, Math.min(100, Math.floor((current / target) * 100)));
}

export const formatNumber = (n) => Math.floor(n).toLocaleString('en-US');
