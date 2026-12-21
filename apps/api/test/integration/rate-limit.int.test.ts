import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../../src/db/client.js';
import { consumeRateLimit, purgeRateLimitEvents } from '../../src/lib/rate-limit.js';
import { openTestDb } from '../helpers/db.js';

let a: DbHandle;
let b: DbHandle;
beforeAll(() => {
  a = openTestDb();
  b = openTestDb(); // a second pool stands in for a second app instance
});
afterAll(async () => {
  await a.close();
  await b.close();
});

describe('PostgreSQL rate limiter (single authority, plan §11.2)', () => {
  it('allows exactly `limit` requests in the window, then reports Retry-After', async () => {
    const key = `t:${randomUUID()}`;
    const rule = { limit: 5, windowMs: 10_000 };
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await consumeRateLimit(a.pool, key, rule));
    expect(results.slice(0, 5).every((r) => r.allowed)).toBe(true);
    expect(results.map((r) => r.remaining).slice(0, 5)).toEqual([4, 3, 2, 1, 0]);
    expect(results[5]).toMatchObject({ allowed: false, remaining: 0 });
    expect(results[5]?.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(results[5]?.retryAfterSec).toBeLessThanOrEqual(10);
  });

  it('admits exactly `limit` of 30 concurrent requests across two instances', async () => {
    const key = `t:${randomUUID()}`;
    const rule = { limit: 5, windowMs: 10_000 };
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => consumeRateLimit((i % 2 === 0 ? a : b).pool, key, rule)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    const stored = await a.pool.query('SELECT 1 FROM rate_limit_events WHERE key = $1', [key]);
    expect(stored.rowCount).toBe(5);
  });

  it('frees capacity once the window passes (database clock)', async () => {
    const key = `t:${randomUUID()}`;
    const rule = { limit: 1, windowMs: 300 };
    expect((await consumeRateLimit(a.pool, key, rule)).allowed).toBe(true);
    expect((await consumeRateLimit(a.pool, key, rule)).allowed).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect((await consumeRateLimit(b.pool, key, rule)).allowed).toBe(true);
  });

  it('keeps keys independent', async () => {
    const rule = { limit: 1, windowMs: 10_000 };
    expect((await consumeRateLimit(a.pool, `t:${randomUUID()}`, rule)).allowed).toBe(true);
    expect((await consumeRateLimit(a.pool, `t:${randomUUID()}`, rule)).allowed).toBe(true);
  });

  it('purges old events', async () => {
    const key = `t:${randomUUID()}`;
    await a.pool.query(
      "INSERT INTO rate_limit_events (key, at) VALUES ($1, clock_timestamp() - interval '5 minutes')",
      [key],
    );
    expect(await purgeRateLimitEvents(a.pool)).toBeGreaterThanOrEqual(1);
    const left = await a.pool.query('SELECT 1 FROM rate_limit_events WHERE key = $1', [key]);
    expect(left.rowCount).toBe(0);
  });
});
