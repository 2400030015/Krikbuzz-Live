import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { seed } from '../../src/db/seed/seed.js';
import { withTransaction } from '../../src/db/tx.js';
import { openTestDb } from '../helpers/db.js';
import { SEED_TEAMS } from '../../src/db/seed/data.js';

const SEED_NAMES = SEED_TEAMS.map((t) => t.name);

const journal = JSON.parse(
  readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
) as { entries: unknown[] };

let h: DbHandle;
beforeAll(() => {
  h = openTestDb();
});
afterAll(async () => {
  await h.close();
});

describe('migrations', () => {
  it('applied every migration to the empty test database', async () => {
    const r = await h.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
    );
    expect(r.rows[0]?.n).toBe(journal.entries.length);
  });

  it('re-running migrations is a no-op', async () => {
    await runMigrations(h.pool);
    const r = await h.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
    );
    expect(r.rows[0]?.n).toBe(journal.entries.length);
  });

  it('created all 23 tables and no citext dependency', async () => {
    const t = await h.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
    );
    expect(t.rows[0]?.n).toBe(23);
    const ext = await h.pool.query("SELECT 1 FROM pg_extension WHERE extname = 'citext'");
    expect(ext.rowCount).toBe(0);
  });

  it('declares only single-table CHECK constraints (no subqueries)', async () => {
    const r = await h.pool.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE contype = 'c' AND connamespace = 'public'::regnamespace`,
    );
    expect(r.rows.length).toBeGreaterThan(50);
    for (const { def } of r.rows) expect(def).not.toMatch(/\bSELECT\b/i);
  });
});

describe('seed (P1-T10)', () => {
  it('is idempotent: running twice leaves 4 teams, 44 players, 1 demo stream', async () => {
    const first = await seed(h.pool);
    const second = await seed(h.pool);
    expect(second.inserted).toEqual({ teams: 0, players: 0, streams: 0 });
    expect(second.teams).toBe(first.teams);
    expect(second.players).toBe(first.players);
    const seeded = await h.pool.query<{ teams: number; players: number }>(
      `SELECT count(DISTINCT t.id)::int AS teams, count(p.id)::int AS players
         FROM teams t JOIN players p ON p.team_id = t.id WHERE t.name = ANY($1)`,
      [SEED_NAMES],
    );
    expect(seeded.rows[0]).toEqual({ teams: 4, players: 44 });
    const demo = await h.pool.query<{ stream_instance_id: string; last_seq: number }>(
      "SELECT stream_instance_id, last_seq FROM match_streams WHERE public_id = 'demo'",
    );
    expect(demo.rowCount).toBe(1);
    expect(demo.rows[0]?.last_seq).toBe(0);
    const chat = await h.pool.query(
      "SELECT 1 FROM chat_streams c JOIN match_streams s ON s.id = c.stream_id WHERE s.public_id = 'demo'",
    );
    expect(chat.rowCount).toBe(1);
  });

  it('keeps the demo stream_instance_id stable across re-seeds', async () => {
    const q = "SELECT stream_instance_id FROM match_streams WHERE public_id = 'demo'";
    const before = (await h.pool.query<{ stream_instance_id: string }>(q)).rows[0];
    await seed(h.pool);
    const after = (await h.pool.query<{ stream_instance_id: string }>(q)).rows[0];
    expect(after).toEqual(before);
  });

  it('gives every team at least 5 bowlers and 11 players', async () => {
    const r = await h.pool.query<{ players: number; bowlers: number }>(
      `SELECT count(*)::int AS players, count(*) FILTER (WHERE p.bowl_skill > 0)::int AS bowlers
         FROM players p JOIN teams t ON t.id = p.team_id WHERE t.name = ANY($1) GROUP BY p.team_id`,
      [SEED_NAMES],
    );
    expect(r.rows).toHaveLength(4);
    for (const row of r.rows) {
      expect(row.players).toBe(11);
      expect(row.bowlers).toBeGreaterThanOrEqual(5);
    }
  });
});

describe('int8 parsing (plan §6.2)', () => {
  it('returns bigint columns as JS numbers', async () => {
    const r = await h.pool.query<{ v: unknown }>('SELECT 9007199254740991::bigint AS v');
    expect(r.rows[0]?.v).toBe(Number.MAX_SAFE_INTEGER);
    expect(typeof r.rows[0]?.v).toBe('number');
  });

  it('refuses values beyond Number.MAX_SAFE_INTEGER', async () => {
    await expect(h.pool.query('SELECT 9007199254740993::bigint AS v')).rejects.toThrow(RangeError);
  });
});

describe('withTransaction', () => {
  it('rolls back and retries the whole function on a serialization failure', async () => {
    await h.pool.query('CREATE TABLE IF NOT EXISTS tx_probe_t (attempt int)');
    let attempts = 0;
    const result = await withTransaction(
      h.pool,
      async (c) => {
        attempts++;
        await c.query('INSERT INTO tx_probe_t VALUES ($1)', [attempts]);
        if (attempts === 1) throw Object.assign(new Error('fake'), { code: '40001' });
        return 'ok';
      },
      { backoffMs: 1 },
    );
    expect(result).toBe('ok');
    expect(attempts).toBe(2);
    const rows = await h.pool.query<{ attempt: number }>('SELECT attempt FROM tx_probe_t');
    expect(rows.rows.map((r) => r.attempt)).toEqual([2]);
    await h.pool.query('DROP TABLE tx_probe_t');
  });

  it('retries a real serialization conflict between two SERIALIZABLE transactions', async () => {
    await h.pool.query('CREATE TABLE ser_probe (k int PRIMARY KEY, v int)');
    await h.pool.query('INSERT INTO ser_probe VALUES (1, 0)');
    let attempts = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const other = h.pool.connect();
    const blocker = (async () => {
      const c = await other;
      await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      await c.query('SELECT v FROM ser_probe WHERE k = 1');
      await gate;
      await c.query('UPDATE ser_probe SET v = v + 100 WHERE k = 1');
      await c.query('COMMIT');
      c.release();
    })();
    const updated = withTransaction(
      h.pool,
      async (c) => {
        attempts++;
        await c.query('SELECT v FROM ser_probe WHERE k = 1');
        if (attempts === 1) {
          release();
          await blocker;
        }
        await c.query('UPDATE ser_probe SET v = v + 1 WHERE k = 1');
      },
      { isolation: 'serializable', backoffMs: 1 },
    );
    await updated;
    expect(attempts).toBe(2);
    const v = await h.pool.query<{ v: number }>('SELECT v FROM ser_probe WHERE k = 1');
    expect(v.rows[0]?.v).toBe(101);
    await h.pool.query('DROP TABLE ser_probe');
  });

  it('does not retry non-retryable errors', async () => {
    let attempts = 0;
    await expect(
      withTransaction(h.pool, () => {
        attempts++;
        return Promise.reject(Object.assign(new Error('boom'), { code: '23505' }));
      }),
    ).rejects.toThrow('boom');
    expect(attempts).toBe(1);
  });
});
