import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema/index.js';

/**
 * int8 (OID 20) → Number, refusing values outside the safe-integer range
 * (plan §6.2). Registered once, process-wide, before any pool is created.
 */
export function parseSafeInt8(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`int8 value ${value} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return n;
}
pg.types.setTypeParser(pg.types.builtins.INT8, parseSafeInt8);

export type Db = NodePgDatabase<typeof schema>;

export interface DbHandle {
  pool: pg.Pool;
  db: Db;
  close: () => Promise<void>;
}

export function createDb(connectionString: string, options: { max?: number } = {}): DbHandle {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    keepAlive: true,
    // Detect dead TCP sessions in seconds, not the OS default of hours.
    keepAliveInitialDelayMillis: 10_000,
    // Bound every statement and abandoned transaction on the server side (plan §6.4).
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
  });
  const db = drizzle(pool, { schema });
  return { pool, db, close: () => pool.end() };
}

/** Drizzle view over a transaction's client (use inside withTransaction). */
export function dbFor(client: pg.PoolClient): Db {
  return drizzle(client, { schema });
}
