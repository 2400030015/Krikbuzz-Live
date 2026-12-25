import { ErrorEnvelopeSchema } from '@krikbuzz/shared';
import { useAuth } from '../stores/auth';

/** What the server said went wrong (or `NETWORK` when it could not be reached). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface Parser<T> {
  parse(value: unknown): T;
}

export async function api<T>(
  path: string,
  schema: Parser<T>,
  init: {
    method?: 'GET' | 'POST' | 'DELETE';
    body?: unknown;
    auth?: boolean;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const token = init.auth === false ? null : useAuth.getState().token;
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET',
      headers: {
        ...init.headers,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      signal: AbortSignal.timeout(10_000),
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection.');
  }
  const body: unknown = await res.json().catch(() => null);
  if (res.ok) return schema.parse(body);
  // A rejected token is useless from now on; keep a newer one if the user just signed in again.
  if (res.status === 401 && token !== null && useAuth.getState().token === token) {
    useAuth.getState().signOut();
    useAuth.getState().watch(); // a session that ends during a match does not close the match
  }
  const envelope = ErrorEnvelopeSchema.safeParse(body);
  if (!envelope.success) {
    throw new ApiError(res.status, 'UNKNOWN', 'The server had a problem. Try again.');
  }
  const { code, message, details } = envelope.data.error;
  throw new ApiError(res.status, code, message, details);
}

export const messageOf = (err: unknown): string =>
  err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
