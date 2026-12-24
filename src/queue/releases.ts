import type { QueueState } from './queue.ts';

const numberOf = (name: string) => /^(\d+)-/.exec(name)?.[1]?.replace(/^0+(?=\d)/, '');

// Which videos go out together, one list per day. Videos with the same number are versions of one
// video, such as "003-sea.mp4" and "003-sea-taglish.mp4". A version that missed its day joins the first list.
export function planReleases(ready: string[], alreadyOut: string[]): string[][] {
  const outNumbers = new Set(alreadyOut.map(numberOf).filter((n) => n !== undefined));
  const days = new Map<string, string[]>();
  const late: string[] = [];
  for (const name of ready) {
    const number = numberOf(name);
    if (number !== undefined && outNumbers.has(number)) late.push(name);
    else {
      const key = number ?? name;
      days.set(key, [...(days.get(key) ?? []), name]);
    }
  }
  const [first = [], ...rest] = days.values();
  const today = [...first, ...late];
  return today.length > 0 ? [today, ...rest] : [];
}

export const uploadedNames = (state: QueueState): string[] =>
  Object.keys(state).filter((name) => ['uploaded', 'cleaned'].includes(state[name]!.status));
