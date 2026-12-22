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
};

export type MetadataResult = { ok: true; value: VideoMetadata } | { ok: false; errors: string[] };

// "Film & Animation". The full list comes from the videoCategories API.
const DEFAULT_CATEGORY = '1';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const THUMBNAIL_NAME = /^[^\\/]+\.(png|jpe?g)$/i;

// Limits from the YouTube Data API videos resource.
export function parseMetadata(raw: unknown, now: Date = new Date()): MetadataResult {
  if (!isRecord(raw)) return { ok: false, errors: ['The metadata file must hold a JSON object.'] };
  const errors: string[] = [];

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

  const privacy = raw.privacy ?? 'public';
  if (!PRIVACY_VALUES.includes(privacy as Privacy)) {
    errors.push(`privacy must be one of ${PRIVACY_VALUES.join(', ')}.`);
  }

  const publishAt = raw.publishAt;
  if (publishAt !== undefined) {
    const date = typeof publishAt === 'string' ? new Date(publishAt) : new Date(NaN);
    if (Number.isNaN(date.getTime()))
      errors.push('publishAt must be a date like 2026-12-10T18:00:00Z.');
    else if (date <= now) errors.push('publishAt must be in the future.');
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
      ...(publishAt !== undefined && { publishAt: publishAt as string }),
      ...(thumbnail !== undefined && { thumbnail: thumbnail as string }),
    },
  };
}
