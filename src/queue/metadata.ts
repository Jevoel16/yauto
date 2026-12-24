import { LANGUAGES, type Language } from './subtitles.ts';

export const PRIVACY_VALUES = ['public', 'unlisted', 'private'] as const;
export type Privacy = (typeof PRIVACY_VALUES)[number];

export type VideoMetadata = {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacy: Privacy;
  publishAt?: string;
  thumbnail?: string;
  madeForKids: boolean;
  // False keeps the video off the Facebook Page.
  facebook: boolean;
  // What is spoken, for the subtitles.
  language: Language;
  // The title of the YouTube playlist it joins.
  playlist?: string;
};

export type MetadataResult = { ok: true; value: VideoMetadata } | { ok: false; errors: string[] };

// "Film & Animation". The full list comes from the videoCategories API.
const DEFAULT_CATEGORY = '1';

const KNOWN_KEYS = [
  'title',
  'description',
  'tags',
  'categoryId',
  'privacy',
  'publishAt',
  'thumbnail',
  'madeForKids',
  'facebook',
  'language',
  'playlist',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const THUMBNAIL_NAME = /^[^\\/]+\.(png|jpe?g)$/i;

// With a time zone, so 18:00 can't quietly mean another hour on YouTube.
const DATE_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// new Date() turns February 30 into March 2, so check that the day exists.
function dayExists(date: string): boolean {
  const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(date.slice(0, 10));
}

// Limits from the YouTube Data API videos resource.
export function parseMetadata(raw: unknown, now: Date = new Date()): MetadataResult {
  if (!isRecord(raw)) return { ok: false, errors: ['The metadata file must hold a JSON object.'] };
  const errors: string[] = [];

  // A misspelled "privacy" would otherwise fall back to public.
  const unknown = Object.keys(raw).filter((key) => !KNOWN_KEYS.includes(key));
  if (unknown.length > 0) {
    errors.push(`Unknown setting: ${unknown.join(', ')}. Use only ${KNOWN_KEYS.join(', ')}.`);
  }

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (title.length === 0 || title.length > 100) errors.push('title must be 1 to 100 characters.');
  if (/[<>]/.test(title)) errors.push('title cannot contain < or >.');

  const description = raw.description ?? '';
  if (typeof description !== 'string') errors.push('description must be text.');
  else if (Buffer.byteLength(description) > 5000)
    errors.push('description must be 5000 bytes or less.');
  else if (/[<>]/.test(description)) errors.push('description cannot contain < or >.');

  const tags = raw.tags ?? [];
  if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string')) {
    errors.push('tags must be a list of text values.');
  } else if (tags.join(',').length > 500) {
    errors.push('tags must add up to 500 characters or less.');
  }

  const categoryId = raw.categoryId ?? DEFAULT_CATEGORY;
  if (typeof categoryId !== 'string' || !/^\d+$/.test(categoryId)) {
    errors.push('categoryId must be a number in quotes, like "1".');
  }

  const privacy = raw.privacy === undefined ? 'public' : raw.privacy;
  if (!PRIVACY_VALUES.includes(privacy as Privacy)) {
    errors.push(`privacy must be one of ${PRIVACY_VALUES.join(', ')}.`);
  }

  const publishAt = raw.publishAt;
  if (publishAt !== undefined) {
    const date =
      typeof publishAt === 'string' && DATE_WITH_ZONE.test(publishAt) && dayExists(publishAt)
        ? new Date(publishAt)
        : new Date(NaN);
    if (Number.isNaN(date.getTime()))
      errors.push(
        'publishAt must be a real date with a time zone, like 2026-12-10T18:00:00+08:00.',
      );
    else if (date <= now) errors.push('publishAt must be in the future.');
    if (privacy !== 'public') {
      errors.push(
        `publishAt makes the video public, so it can't be ${String(privacy)} too. Remove one.`,
      );
    }
  }

  const thumbnail = raw.thumbnail;
  if (
    thumbnail !== undefined &&
    (typeof thumbnail !== 'string' || !THUMBNAIL_NAME.test(thumbnail))
  ) {
    errors.push('thumbnail must be a .png or .jpg file name in the queue folder.');
  }

  const madeForKids = raw.madeForKids ?? false;
  if (typeof madeForKids !== 'boolean') errors.push('madeForKids must be true or false.');

  const facebook = raw.facebook ?? true;
  if (typeof facebook !== 'boolean') errors.push('facebook must be true or false.');

  const language = raw.language ?? 'en';
  if (!LANGUAGES.includes(language as Language)) {
    errors.push(`language must be one of ${LANGUAGES.join(', ')}.`);
  }

  const playlist = raw.playlist;
  if (
    playlist !== undefined &&
    (typeof playlist !== 'string' || !/^[^<>]{1,150}$/.test(playlist) || !playlist.trim())
  ) {
    errors.push('playlist must be 1 to 150 characters, without < or >.');
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      title,
      description: description as string,
      tags: tags as string[],
      categoryId: categoryId as string,
      privacy: privacy as Privacy,
      madeForKids: madeForKids as boolean,
      facebook: facebook as boolean,
      language: language as Language,
      ...(publishAt !== undefined && { publishAt: new Date(publishAt as string).toISOString() }),
      ...(thumbnail !== undefined && { thumbnail: thumbnail as string }),
      ...(playlist !== undefined && { playlist: (playlist as string).trim() }),
    },
  };
}
