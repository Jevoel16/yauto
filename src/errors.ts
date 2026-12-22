// Errors the CLI shows to the user as-is. Anything else is treated as a bug.
export class AppError extends Error {
  override name = 'AppError';
}

// The request made sense, but not in the queue's current state. The dashboard answers 409.
export class ConflictError extends AppError {
  override name = 'ConflictError';
}
