import type { ZodError } from 'zod';

/** An error that maps directly to an HTTP status and the §8.1 error envelope. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function validationError(err: ZodError): HttpError {
  return new HttpError(400, 'VALIDATION_ERROR', 'Request body is invalid', {
    issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  });
}

export const unauthorized = (message = 'Authentication required') =>
  new HttpError(401, 'UNAUTHORIZED', message);

export const forbidden = (message = 'Insufficient role') =>
  new HttpError(403, 'FORBIDDEN', message);
