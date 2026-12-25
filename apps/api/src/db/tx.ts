import type pg from 'pg';

/** PostgreSQL SQLSTATEs that are safe to retry: serialization_failure, deadlock_detected. */
export const RETRYABLE_SQLSTATES = new Set(['40001', '40P01']);

export function sqlState(err: unknown): string | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && typeof cur === 'object' && cur !== null; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable';

export interface TxOptions {
  isolation?: IsolationLevel;
  readOnly?: boolean;
  /** Extra attempts after the first on a retryable SQLSTATE (default 3). */
  retries?: number;
  /** Base backoff in ms; attempt n waits base × 2^(n-1) plus jitter (default 10). */
  backoffMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn` inside BEGIN … COMMIT on a dedicated client (plan §6.4), rolling back on
 * any error and retrying the whole function on serialization failures and deadlocks.
 * `fn` must therefore be safe to re-run: no side effects outside the transaction.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
  options: TxOptions = {},
): Promise<T> {
  const retries = options.retries ?? 3;
  const base = options.backoffMs ?? 10;
  const mode = [
    `ISOLATION LEVEL ${(options.isolation ?? 'read committed').toUpperCase()}`,
    options.readOnly === true ? 'READ ONLY' : 'READ WRITE',
  ].join(' ');

  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      await client.query(`BEGIN ${mode}`);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch((e: unknown) => {
        broken = e instanceof Error ? e : new Error(String(e));
      });
      const state = sqlState(err);
      if (state !== undefined && RETRYABLE_SQLSTATES.has(state) && attempt < retries) {
        await sleep(base * 2 ** attempt + Math.random() * base);
        continue;
      }
      throw err;
    } finally {
      client.release(broken); // a connection that could not roll back is closed, not reused
    }
  }
}
