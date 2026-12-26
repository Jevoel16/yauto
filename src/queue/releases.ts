const PER_DAY = 2;

// Long videos go out next to that day's Shorts instead of waiting behind every numbered video.
const isLong = (name: string) => /^long-\d+-/.test(name);

const isTaglish = (name: string) => /-taglish\.[^.]+$/i.test(name);

// Which videos go out together, one list per day: two Shorts, every English one before the first Taglish one.
// Long videos, such as "long-01-sky.mp4", join these lists from the first one on, one a day.
export function planReleases(ready: string[]): string[][] {
  const shorts = ready.filter((name) => !isLong(name));
  const ordered = [...shorts.filter((n) => !isTaglish(n)), ...shorts.filter(isTaglish)];
  const releases: string[][] = [];
  for (let i = 0; i < ordered.length; i += PER_DAY) releases.push(ordered.slice(i, i + PER_DAY));
  for (const [day, name] of ready.filter(isLong).entries()) {
    releases[day] = [...(releases[day] ?? []), name];
  }
  return releases;
}
