import { AppError, RetryableError, TryLaterError } from '../errors.ts';
import { request } from '../http.ts';

export const GRAPH_VERSION = 'v27.0';
export const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`;

type GraphError = {
  error?: { message?: string; code?: number; is_transient?: boolean; error_user_msg?: string };
  // The upload host has its own error shape.
  debug_info?: { message?: string; retriable?: boolean };
};

const RATE_LIMIT_CODES = [4, 17, 32, 613];
const isPermissionCode = (code: number) => code === 10 || (code >= 200 && code <= 299);

// Turns a failed Facebook response into a message the user can act on.
export async function graphError(res: Response, action: string): Promise<AppError> {
  const body = ((await res.json().catch(() => null)) ?? {}) as GraphError;
  const code = body.error?.code ?? 0;
  if (code === 190) {
    return new TryLaterError(
      `${action} failed: Facebook sign-in expired. Run facebook-auth again.`,
    );
  }
  if (RATE_LIMIT_CODES.includes(code) || code === 368) {
    return new TryLaterError(`${action} failed: Facebook is limiting this Page. Try again later.`);
  }
  const detail =
    body.error?.error_user_msg ?? body.error?.message ?? body.debug_info?.message ?? res.statusText;
  if (isPermissionCode(code)) {
    return new TryLaterError(
      `${action} failed: a Facebook permission is missing (${detail}). Run facebook-auth again.`,
    );
  }
  const message = `${action} failed (${res.status}): ${detail}`;
  const temporary =
    res.status >= 500 ||
    res.status === 429 ||
    res.status === 408 ||
    body.error?.is_transient === true ||
    body.debug_info?.retriable === true;
  return temporary ? new RetryableError(message) : new AppError(message);
}

export async function graph<T>(
  action: string,
  url: string,
  token: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await request(url, {
    ...init,
    // A redirect could carry the token to another host.
    redirect: 'error',
    headers: { ...(init.headers as Record<string, string>), Authorization: `OAuth ${token}` },
  });
  if (!res.ok) throw await graphError(res, action);
  try {
    return (await res.json()) as T;
  } catch {
    // Facebook said yes, but the answer got lost on the way.
    throw new RetryableError(`${action}: Facebook's answer couldn't be read.`);
  }
}
