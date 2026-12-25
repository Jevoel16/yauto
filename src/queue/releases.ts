import type { QueueState } from './queue.ts';

// Long videos go out next to that day's Shorts instead of waiting behind every numbered video.
const isLong = (name: string) => /^long-\d+-/.test(name);

const numberOf = (name: string) => /^(\d+)-/.exec(name)?.[1]?.replace(/^0+(?=\d)/, '');

// Which videos go out together, one list per day. Videos with the same number are versions of one
// video, such as "003-sea.mp4" and "003-sea-taglish.mp4". A version that missed its day joins the first list.
// Long videos, such as "long-01-sky.mp4", join these lists from the first one on, one a day.
export function planReleases(ready: string[], alreadyOut: string[]): string[][] {
  const outNumbers = new Set(alreadyOut.map(numberOf).filter((n) => n !== undefined));
  const days = new Map<string, string[]>();
  const late: string[] = [];
  for (const name of ready.filter((n) => !isLong(n))) {
    const number = numberOf(name);
    if (number !== undefined && outNumbers.has(number)) late.push(name);
    else {
      const key = number ?? name;
      days.set(key, [...(days.get(key) ?? []), name]);
    }
  }
  const [first = [], ...rest] = days.values();
  const today = [...first, ...late];
  const releases = today.length > 0 ? [today, ...rest] : [];
  for (const [day, name] of ready.filter(isLong).entries()) {
    releases[day] = [...(releases[day] ?? []), name];
  }
  return releases;
}

export const uploadedNames = (state: QueueState): string[] =>
  Object.keys(state).filter((name) => ['uploaded', 'cleaned'].includes(state[name]!.status));
