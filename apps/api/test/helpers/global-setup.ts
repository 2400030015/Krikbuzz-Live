import pg from 'pg';
import { assertTestDatabase } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';

/**
 * Resets the *_test database and migrates it from empty (plan P1 gate). Refuses to
 * touch anything that is not a test database (SEC-14).
 */
export default async function setup(): Promise<void> {
  assertTestDatabase(process.env);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE');
    await pool.query('CREATE SCHEMA public');
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
}
