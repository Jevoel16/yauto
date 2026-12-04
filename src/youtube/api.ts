import { AppError } from '../errors.ts';

type ApiErrorBody = { error?: { message?: string; errors?: { reason?: string }[] } };

// Turns a failed Google API response into a message the user can act on.
export async function apiError(res: Response, action: string): Promise<AppError> {
  const body = (await res.json().catch(() => ({}))) as ApiErrorBody;
  const reason = body.error?.errors?.[0]?.reason;
  if (reason === 'quotaExceeded' || reason === 'uploadLimitExceeded') {
    return new AppError(
      `${action} failed: the daily YouTube API quota is used up. Try again tomorrow.`,
    );
  }
  if (res.status === 401) return new AppError(`${action} failed: sign-in expired. Run auth again.`);
  return new AppError(`${action} failed (${res.status}): ${body.error?.message ?? res.statusText}`);
}
