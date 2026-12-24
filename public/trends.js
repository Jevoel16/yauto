// Numbers and shapes for the daily charts. Drawing them is in app.js.

export const RANGES = [28, 90, 365];

export const METRICS = [
  { key: 'views', name: 'Views' },
  { key: 'watchHours', name: 'Watch hours, without Shorts' },
  { key: 'subscribers', name: 'Net new subscribers' },
];

// The next 1, 2, 3 or 5 times a power of ten, so the axis ends on a round number.
export function niceMax(value) {
  if (value <= 0) return 0;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 3, 5, 10].map((step) => step * power).find((n) => n >= value) ?? 10 * power;
}

// Points in percent of the plot, x from the left and y from the top.
export function plot(values) {
  const top = niceMax(Math.max(...values));
  const bottom = -niceMax(-Math.min(...values));
  // A flat line at zero sits at the bottom.
  const span = top - bottom || 1;
  const y = (v) => 100 - ((v - bottom) / span) * 100;
  return {
    top,
    bottom,
    zero: y(0),
    points: values.map((v, i) => ({ x: (i / Math.max(1, values.length - 1)) * 100, y: y(v) })),
  };
}

export function formatAmount(n) {
  return n.toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 10 ? 1 : 0 });
}

// The days are plain dates, so read them as UTC or they shift in other time zones.
export function formatDay(date) {
  return new Date(date).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
