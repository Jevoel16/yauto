import { addDays, type DailyStats } from '../monetization/forecast.ts';
import type { ChannelMetrics } from '../monetization/progress.ts';
import { request } from '../http.ts';
import { apiError } from './api.ts';
import { AppError } from '../errors.ts';

const DATA_URL = 'https://www.googleapis.com/youtube/v3';
const ANALYTICS_URL = 'https://youtubeanalytics.googleapis.com/v2/reports';
const DAY_MS = 24 * 60 * 60 * 1000;

type ReportRow = [string, number, number];
// [day, views, subscribersGained, subscribersLost]
type DayRow = [string, number, number, number];
// [day, creatorContentType, views, estimatedMinutesWatched]
type DayTypeRow = [string, string, number, number];

// YouTube's daily numbers arrive 2 to 3 days late.
const REPORT_DELAY_DAYS = 3;
const HISTORY_DAYS = 365;

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function getJson<T>(url: string, accessToken: string, action: string): Promise<T> {
  const res = await request(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw await apiError(res, action);
  return (await res.json()) as T;
}

async function report<Row>(
  accessToken: string,
  days: number,
  now: Date,
  query: { metrics: string; dimensions: string },
): Promise<Row[]> {
  const params = new URLSearchParams({
    ids: 'channel==MINE',
    startDate: isoDate(new Date(now.getTime() - days * DAY_MS)),
    endDate: isoDate(now),
    ...query,
  });
  const data = await getJson<{ rows?: Row[] }>(
    `${ANALYTICS_URL}?${params}`,
    accessToken,
    'Reading YouTube Analytics',
  );
  return data.rows ?? [];
}

// Rows of [creatorContentType, views, estimatedMinutesWatched] for the last `days` days.
function viewsByContentType(accessToken: string, days: number, now: Date): Promise<ReportRow[]> {
  return report(accessToken, days, now, {
    metrics: 'views,estimatedMinutesWatched',
    dimensions: 'creatorContentType',
  });
}

export function sumReport(rows: ReportRow[]): { shortsViews: number; longFormHours: number } {
  let shortsViews = 0;
  let longFormMinutes = 0;
  for (const [type, views, minutes] of rows) {
    // Shorts watch time doesn't count toward the watch-hours requirement.
    if (type.toUpperCase() === 'SHORTS') shortsViews += views;
    else longFormMinutes += minutes;
  }
  return { shortsViews, longFormHours: longFormMinutes / 60 };
}

async function channelInfo(accessToken: string) {
  type Channels = {
    items?: {
      statistics: { subscriberCount: string };
      contentDetails: { relatedPlaylists: { uploads: string } };
    }[];
  };
  const data = await getJson<Channels>(
    `${DATA_URL}/channels?part=statistics,contentDetails&mine=true`,
    accessToken,
    'Reading the channel',
  );
  const channel = data.items?.[0];
  if (!channel) throw new AppError('This Google account has no YouTube channel.');
  return {
    subscribers: Number(channel.statistics.subscriberCount),
    uploadsPlaylist: channel.contentDetails.relatedPlaylists.uploads,
  };
}

async function countRecentUploads(
  accessToken: string,
  playlistId: string,
  since: Date,
): Promise<number> {
  type Page = {
    nextPageToken?: string;
    items?: { contentDetails: { videoPublishedAt?: string } }[];
  };
  let count = 0;
  let pageToken = '';
  // The uploads playlist is newest first, so stop at the first older video.
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({ part: 'contentDetails', playlistId, maxResults: '50' });
    if (pageToken) params.set('pageToken', pageToken);
    const data = await getJson<Page>(
      `${DATA_URL}/playlistItems?${params}`,
      accessToken,
      'Listing uploads',
    );
    for (const item of data.items ?? []) {
      const published = item.contentDetails.videoPublishedAt;
      if (!published) continue;
      if (new Date(published) < since) return count;
      count++;
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return count;
}

export async function fetchChannelMetrics(
  accessToken: string,
  now = new Date(),
): Promise<ChannelMetrics> {
  const [channel, year, quarter] = await Promise.all([
    channelInfo(accessToken),
    viewsByContentType(accessToken, 365, now),
    viewsByContentType(accessToken, 90, now),
  ]);
  const uploads90d = await countRecentUploads(
    accessToken,
    channel.uploadsPlaylist,
    new Date(now.getTime() - 90 * DAY_MS),
  );
  return {
    subscribers: channel.subscribers,
    watchHours365d: sumReport(year).longFormHours,
    shortsViews90d: sumReport(quarter).shortsViews,
    uploads90d,
  };
}

// One entry per day, oldest first. YouTube leaves out days without activity, so those become zeros.
export function toDaily(totals: DayRow[], byType: DayTypeRow[], today: string): DailyStats[] {
  const lastDays = [totals, byType]
    .filter((rows) => rows.length > 0)
    .map((rows) => rows.map((row) => row[0]).reduce((a, b) => (a > b ? a : b)));
  // Stop where both reports have numbers, so a late report doesn't look like a drop to zero.
  const end = [lastDays.sort()[0] ?? '', addDays(today, -REPORT_DELAY_DAYS)].sort()[1]!;

  const days = new Map<string, DailyStats>();
  for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
    const date = addDays(end, -i);
    days.set(date, { date, views: 0, shortsViews: 0, watchHours: 0, subscribers: 0 });
  }
  for (const [date, views, gained, lost] of totals) {
    const day = days.get(date);
    if (day) Object.assign(day, { views, subscribers: gained - lost });
  }
  for (const [date, type, views, minutes] of byType) {
    const day = days.get(date);
    if (!day) continue;
    const { shortsViews, longFormHours } = sumReport([[type, views, minutes]]);
    day.shortsViews += shortsViews;
    day.watchHours += longFormHours;
  }
  return [...days.values()];
}

export async function fetchDailyStats(
  accessToken: string,
  now = new Date(),
): Promise<DailyStats[]> {
  // Enough extra days to still cover the full history when the report runs late.
  const span = HISTORY_DAYS + REPORT_DELAY_DAYS;
  const [totals, byType] = await Promise.all([
    report<DayRow>(accessToken, span, now, {
      metrics: 'views,subscribersGained,subscribersLost',
      dimensions: 'day',
    }),
    report<DayTypeRow>(accessToken, span, now, {
      metrics: 'views,estimatedMinutesWatched',
      dimensions: 'day,creatorContentType',
    }),
  ]);
  return toDaily(totals, byType, isoDate(now));
}
