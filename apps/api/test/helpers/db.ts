import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect } from 'vitest';
import { assertTestDatabase } from '../../src/config/env.js';
import { createDb, type DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';

export function openTestDb(): DbHandle {
  assertTestDatabase(process.env);
  const url = process.env.DATABASE_URL;
  if (url === undefined) throw new Error('DATABASE_URL missing');
  return createDb(url, { max: 5 });
}

/** Asserts a promise rejects with a PostgreSQL error (SQLSTATE and optionally constraint). */
export async function expectPgError(
  promise: Promise<unknown>,
  expected: { code: string; constraint?: string },
): Promise<void> {
  try {
    await promise;
  } catch (err) {
    const e = err as { code?: string; constraint?: string; message?: string };
    expect({ code: e.code, constraint: e.constraint }).toMatchObject(expected);
    return;
  }
  throw new Error(`expected PostgreSQL error ${JSON.stringify(expected)}, but the query succeeded`);
}

export const PG = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  checkViolation: '23514',
  restrictViolation: '23001',
} as const;

export interface Fixture {
  streamId: string;
  matchId: string;
  inningsId: string;
  teamA: string;
  teamB: string;
  batters: string[];
  bowlers: string[];
}

/**
 * Creates an isolated stream + live match (cycle 1) + live innings 1. Each test gets its
 * own stream because balls are append-only and can never be cleaned up.
 */
export async function createFixture(pool: pg.Pool): Promise<Fixture> {
  await seed(pool);
  const teams = await pool.query<{ id: string }>('SELECT id FROM teams ORDER BY name LIMIT 2');
  const [a, b] = teams.rows.map((r) => r.id);
  if (a === undefined || b === undefined) throw new Error('seed teams missing');
  const playersOf = async (team: string) =>
    (
      await pool.query<{ id: string }>(
        'SELECT id FROM players WHERE team_id = $1 ORDER BY batting_order',
        [team],
      )
    ).rows.map((r) => r.id);
  const batters = await playersOf(a);
  const bowlers = (await playersOf(b)).slice(5);

  const streamId = randomUUID();
  const matchId = randomUUID();
  const inningsId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO match_streams (id, public_id, stream_instance_id, current_match_id)
       VALUES ($1, $2, $3, $4)`,
      [streamId, `t-${streamId.slice(0, 8)}`, randomUUID(), matchId],
    );
    await client.query(
      `INSERT INTO matches (id, stream_id, cycle_no, team_a_id, team_b_id, batting_first_id, toss_winner_id, seed)
       VALUES ($1, $2, 1, $3, $4, $3, $3, 42)`,
      [matchId, streamId, a, b],
    );
    await client.query(
      `INSERT INTO innings (id, match_id, innings_no, batting_team_id, bowling_team_id,
                            striker_id, non_striker_id, current_bowler_id)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7)`,
      [inningsId, matchId, a, b, batters[0], batters[1], bowlers[0]],
    );
    await client.query('INSERT INTO chat_streams (stream_id) VALUES ($1)', [streamId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return { streamId, matchId, inningsId, teamA: a, teamB: b, batters, bowlers };
}

/** A valid legal dot ball for the fixture; override any column (snake_case). */
export function ballRow(fx: Fixture, seq: number, overrides: Record<string, unknown> = {}) {
  return {
    stream_id: fx.streamId,
    seq,
    match_id: fx.matchId,
    innings_id: fx.inningsId,
    innings_no: 1,
    over_index: 0,
    ball_in_over: 1,
    delivery_in_over: 1,
    batter_id: fx.batters[0],
    non_striker_id: fx.batters[1],
    bowler_id: fx.bowlers[0],
    runs_bat: 0,
    extra_type: 'none',
    extra_runs: 0,
    total_runs: 0,
    is_legal: true,
    is_free_hit: false,
    is_wicket: false,
    wicket_kind: null,
    dismissed_id: null,
    fielder_id: null,
    bowler_credited: false,
    team_runs_after: 0,
    team_wickets_after: 0,
    team_legal_balls_after: 1,
    batter_runs_after: 0,
    batter_balls_after: 1,
    bowler_runs_after: 0,
    bowler_wickets_after: 0,
    bowler_legal_balls_after: 1,
    target: null,
    outcome_code: '0',
    generated_at: new Date(),
    ...overrides,
  };
}

export async function insertRow(
  q: pg.Pool | pg.PoolClient,
  table: string,
  row: Record<string, unknown>,
): Promise<pg.QueryResult> {
  const cols = Object.keys(row);
  const params = cols.map((_, i) => `$${i + 1}`);
  return q.query(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${params.join(', ')}) RETURNING *`,
    Object.values(row),
  );
}
