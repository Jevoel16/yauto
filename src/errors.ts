// Errors the CLI shows to the user as-is. Anything else is treated as a bug.
export class AppError extends Error {
  override name = 'AppError';
}
