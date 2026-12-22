// Errors the CLI shows to the user as-is. Anything else is treated as a bug.
export class AppError extends Error {
  override name = 'AppError';
}

// Worth sending again in a moment: the network dropped or Google had a server error.
export class RetryableError extends AppError {
  override name = 'RetryableError';
}

// Not the video's fault, and only time or a new sign-in fixes it. It doesn't use up an attempt.
export class TryLaterError extends AppError {
  override name = 'TryLaterError';
}

// The request made sense, but not in the queue's current state. The dashboard answers 409.
export class ConflictError extends AppError {
  override name = 'ConflictError';
}
