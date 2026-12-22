import { RetryableError } from './errors.ts';

// fetch, but a dropped connection becomes a message the user can act on.
export async function request(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    const cause = (error as Error).cause;
    const reason = cause instanceof Error ? cause.message : (error as Error).message;
    throw new RetryableError(`Couldn't reach ${new URL(url).host}. Are you online? (${reason})`);
  }
}
