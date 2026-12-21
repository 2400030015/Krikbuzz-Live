import type pg from 'pg';
import { withTransaction } from '../db/tx.js';
import { HttpError } from './errors.js';

export interface RateLimitRule {
  /** Maximum requests allowed within the window. */
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * The single authoritative limiter (plan §11.2): one PostgreSQL counter per key, one
 * clock (the database's clock_timestamp()), serialised per key by an advisory
 * transaction lock, shared by every app instance. A rejected request is not recorded.
 */
export async function consumeRateLimit(
  pool: pg.Pool,
  key: string,
  rule: RateLimitRule,
): Promise<RateLimitResult> {
  return withTransaction(pool, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    const window = `${rule.windowMs} milliseconds`;
    const r = await c.query<{ n: number; retry_ms: number | null }>(
      `SELECT count(*)::int AS n,
              ceil(extract(epoch FROM (min(at) + $2::interval - clock_timestamp())) * 1000)::int AS retry_ms
         FROM rate_limit_events
        WHERE key = $1 AND at > clock_timestamp() - $2::interval`,
      [key, window],
    );
    const n = r.rows[0]?.n ?? 0;
    if (n >= rule.limit) {
      const retryMs = Math.max(r.rows[0]?.retry_ms ?? rule.windowMs, 1);
      return { allowed: false, remaining: 0, retryAfterSec: Math.ceil(retryMs / 1000) };
    }
    await c.query('INSERT INTO rate_limit_events (key) VALUES ($1)', [key]);
    return { allowed: true, remaining: rule.limit - n - 1, retryAfterSec: 0 };
  });
}

/** Throws 429 RATE_LIMITED (with Retry-After) when the key is over its limit. */
export async function enforceRateLimit(
  pool: pg.Pool,
  key: string,
  rule: RateLimitRule,
): Promise<void> {
  const r = await consumeRateLimit(pool, key, rule);
  if (!r.allowed) {
    throw new HttpError(
      429,
      'RATE_LIMITED',
      'Too many requests',
      { retryAfterSec: r.retryAfterSec },
      { 'retry-after': String(r.retryAfterSec) },
    );
  }
}

/** Deletes events older than the longest window in use (run every minute). */
export async function purgeRateLimitEvents(pool: pg.Pool, olderThanMs = 120_000): Promise<number> {
  const r = await pool.query(
    'DELETE FROM rate_limit_events WHERE at < clock_timestamp() - $1::interval',
    [`${olderThanMs} milliseconds`],
  );
  return r.rowCount ?? 0;
}
