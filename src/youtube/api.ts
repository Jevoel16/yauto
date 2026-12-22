import { AppError, RetryableError, TryLaterError } from '../errors.ts';

type ApiErrorBody = { error?: { message?: string; errors?: { reason?: string }[] } };

// Turns a failed Google API response into a message the user can act on.
export async function apiError(res: Response, action: string): Promise<AppError> {
  const body = (await res.json().catch(() => ({}))) as ApiErrorBody;
  const reason = body.error?.errors?.[0]?.reason;
  if (reason === 'quotaExceeded' || reason === 'uploadLimitExceeded') {
    return new TryLaterError(
      `${action} failed: the daily YouTube API quota is used up. Try again tomorrow.`,
    );
  }
  if (res.status === 401) {
    return new TryLaterError(`${action} failed: sign-in expired. Run auth again.`);
  }
  const message = `${action} failed (${res.status}): ${body.error?.message ?? res.statusText}`;
  const temporary = res.status >= 500 || res.status === 429 || res.status === 408;
  return temporary ? new RetryableError(message) : new AppError(message);
}
