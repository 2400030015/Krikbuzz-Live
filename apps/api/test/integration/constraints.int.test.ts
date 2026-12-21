import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../../src/db/client.js';
import {
  PG,
  ballRow,
  createFixture,
  expectPgError,
  insertRow,
  openTestDb,
  type Fixture,
} from '../helpers/db.js';

let h: DbHandle;
beforeAll(() => {
  h = openTestDb();
});
afterAll(async () => {
  await h.close();
});

async function newUser(email = `u-${randomUUID()}@example.com`) {
  const r = await insertRow(h.pool, 'users', {
    id: randomUUID(),
    email,
    name: 'Riya',
    password_hash: 'x',
  });
  return r.rows[0] as { id: string; role: string; token_version: number };
}

async function newOver(fx: Fixture, overIndex: number, status = 'open') {
  const r = await insertRow(h.pool, 'overs', {
    id: randomUUID(),
    match_id: fx.matchId,
    innings_id: fx.inningsId,
    innings_no: 1,
    over_index: overIndex,
    status,
    locked_at_seq: status === 'open' ? null : 1,
  });
  return r.rows[0] as { id: string };
}

describe('users', () => {
  it('defaults to role fan, token_version 0', async () => {
    const u = await newUser();
    expect(u.role).toBe('fan');
    expect(u.token_version).toBe(0);
  });

  it('rejects upper-case emails, duplicate emails and unknown roles', async () => {
    await expectPgError(newUser('Riya@Example.com'), {
      code: PG.checkViolation,
      constraint: 'users_email_lower',
    });
    const email = `dup-${randomUUID()}@example.com`;
    await newUser(email);
    await expectPgError(newUser(email), { code: PG.uniqueViolation });
    await expectPgError(
      insertRow(h.pool, 'users', {
        id: randomUUID(),
        email: `r-${randomUUID()}@example.com`,
        name: 'X',
        password_hash: 'x',
        role: 'root',
      }),
      { code: PG.checkViolation, constraint: 'users_role' },
    );
  });
});

describe('players', () => {
  it('rejects a bowling skill without a bowling type (NULL must not satisfy the CHECK)', async () => {
    const c = await h.pool.connect();
    try {
      await c.query('BEGIN');
      const team = await insertRow(c, 'teams', {
        id: randomUUID(),
        name: `Test XI ${randomUUID()}`,
        short_code: 'ZZQ',
        color: '#123456',
      });
      await expectPgError(
        insertRow(c, 'players', {
          id: randomUUID(),
          team_id: (team.rows[0] as { id: string }).id,
          name: 'Test Player',
          short_name: 'T. Player',
          batting_order: 11,
          role: 'bowl',
          bat_skill: 10,
          bowl_skill: 50,
        }),
        { code: PG.checkViolation, constraint: 'players_bowl_type' },
      );
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});

describe('balls', () => {
  it('accepts a valid delivery and records recorded_at from the row clock', async () => {
    const fx = await createFixture(h.pool);
    const r = await insertRow(h.pool, 'balls', ballRow(fx, 1));
    const row = r.rows[0] as { seq: number; id: number; recorded_at: Date };
    expect(row.seq).toBe(1);
    expect(typeof row.id).toBe('number');
    expect(row.recorded_at).toBeInstanceOf(Date);
  });

  it('rejects a duplicate seq in the same stream (UNIQUE(stream_id, seq))', async () => {
    const fx = await createFixture(h.pool);
    await insertRow(h.pool, 'balls', ballRow(fx, 1));
    await expectPgError(insertRow(h.pool, 'balls', ballRow(fx, 1)), {
      code: PG.uniqueViolation,
      constraint: 'balls_stream_seq_uq',
    });
  });

  it('allows the same seq in a different stream', async () => {
    const a = await createFixture(h.pool);
    const b = await createFixture(h.pool);
    await insertRow(h.pool, 'balls', ballRow(a, 7));
    await expect(insertRow(h.pool, 'balls', ballRow(b, 7))).resolves.toBeDefined();
  });

  it('rejects UPDATE, DELETE and TRUNCATE (append-only trigger)', async () => {
    const fx = await createFixture(h.pool);
    await insertRow(h.pool, 'balls', ballRow(fx, 1));
    await expectPgError(
      h.pool.query('UPDATE balls SET runs_bat = 6 WHERE stream_id = $1', [fx.streamId]),
      { code: PG.restrictViolation },
    );
    await expectPgError(h.pool.query('DELETE FROM balls WHERE stream_id = $1', [fx.streamId]), {
      code: PG.restrictViolation,
    });
    await expectPgError(h.pool.query('TRUNCATE balls CASCADE'), {
      code: PG.restrictViolation,
    });
  });

  it('rejects a ball whose innings belongs to another match (composite FK)', async () => {
    const a = await createFixture(h.pool);
    const b = await createFixture(h.pool);
    await expectPgError(insertRow(h.pool, 'balls', ballRow(a, 1, { innings_id: b.inningsId })), {
      code: PG.foreignKeyViolation,
      constraint: 'balls_innings_match_fk',
    });
  });

  it('rejects a ball whose match belongs to another stream (composite FK)', async () => {
    const a = await createFixture(h.pool);
    const b = await createFixture(h.pool);
    await expectPgError(insertRow(h.pool, 'balls', ballRow(a, 1, { stream_id: b.streamId })), {
      code: PG.foreignKeyViolation,
      constraint: 'balls_match_stream_fk',
    });
  });

  it.each([
    ['balls_total', { runs_bat: 4, total_runs: 5, outcome_code: '4' }],
    ['balls_legal', { extra_type: 'wide', extra_runs: 1, total_runs: 1, is_legal: true }],
    [
      'balls_extra_shape',
      { extra_type: 'wide', runs_bat: 2, extra_runs: 1, total_runs: 3, is_legal: false },
    ],
    ['balls_wicket_shape', { is_wicket: true, wicket_kind: 'bowled', bowler_credited: true }],
    [
      'balls_bowler_credit',
      { is_wicket: true, wicket_kind: 'run_out', dismissed_id: 'BATTER0', bowler_credited: true },
    ],
    [
      'balls_free_hit_dismissal',
      {
        is_free_hit: true,
        is_wicket: true,
        wicket_kind: 'bowled',
        dismissed_id: 'BATTER0',
        bowler_credited: true,
      },
    ],
    [
      'balls_no_ball_dismissal',
      {
        extra_type: 'no_ball',
        extra_runs: 1,
        total_runs: 1,
        is_legal: false,
        is_wicket: true,
        wicket_kind: 'caught',
        dismissed_id: 'BATTER0',
        bowler_credited: true,
      },
    ],
    ['balls_over_index', { over_index: 20 }],
    ['balls_batters_differ', { non_striker_id: 'BATTER0' }],
    ['balls_target', { target: 150 }],
    ['balls_target', { innings_no: 2, target: null }],
    ['balls_seq', { seq: 0 }],
  ])('rejects an invalid row: %s', async (constraint, overrides) => {
    const fx = await createFixture(h.pool);
    const resolved = Object.fromEntries(
      Object.entries(overrides).map(([k, v]) => [k, v === 'BATTER0' ? fx.batters[0] : v]),
    );
    const seq = typeof resolved.seq === 'number' ? resolved.seq : 1;
    await expectPgError(insertRow(h.pool, 'balls', ballRow(fx, seq, resolved)), {
      code: PG.checkViolation,
      constraint,
    });
  });

  it('accepts a stumping off a wide (bowler credited) and a run-out on a free hit', async () => {
    const fx = await createFixture(h.pool);
    await insertRow(
      h.pool,
      'balls',
      ballRow(fx, 1, {
        extra_type: 'wide',
        extra_runs: 1,
        total_runs: 1,
        is_legal: false,
        is_wicket: true,
        wicket_kind: 'stumped',
        dismissed_id: fx.batters[0],
        bowler_credited: true,
        team_legal_balls_after: 0,
        batter_balls_after: 0,
        bowler_legal_balls_after: 0,
        team_runs_after: 1,
        bowler_runs_after: 1,
        team_wickets_after: 1,
        bowler_wickets_after: 1,
      }),
    );
    await expect(
      insertRow(
        h.pool,
        'balls',
        ballRow(fx, 2, {
          is_free_hit: true,
          is_wicket: true,
          wicket_kind: 'run_out',
          dismissed_id: fx.batters[1],
          bowler_credited: false,
        }),
      ),
    ).resolves.toBeDefined();
  });
});

describe('match streams and cycles', () => {
  it('allows only one live match per stream', async () => {
    const fx = await createFixture(h.pool);
    await expectPgError(
      insertRow(h.pool, 'matches', {
        id: randomUUID(),
        stream_id: fx.streamId,
        cycle_no: 2,
        team_a_id: fx.teamA,
        team_b_id: fx.teamB,
        batting_first_id: fx.teamA,
        toss_winner_id: fx.teamB,
        seed: 1,
      }),
      { code: PG.uniqueViolation, constraint: 'matches_one_live_per_stream' },
    );
  });

  it('allows the next cycle once the previous match is completed', async () => {
    const fx = await createFixture(h.pool);
    await h.pool.query(
      `UPDATE matches SET status = 'completed', completed_at = now(), result_text = 'Tie' WHERE id = $1`,
      [fx.matchId],
    );
    await expect(
      insertRow(h.pool, 'matches', {
        id: randomUUID(),
        stream_id: fx.streamId,
        cycle_no: 2,
        team_a_id: fx.teamA,
        team_b_id: fx.teamB,
        batting_first_id: fx.teamB,
        toss_winner_id: fx.teamB,
        seed: 2,
      }),
    ).resolves.toBeDefined();
  });

  it('rejects a completed match without result fields', async () => {
    const fx = await createFixture(h.pool);
    await expectPgError(
      h.pool.query(`UPDATE matches SET status = 'completed' WHERE id = $1`, [fx.matchId]),
      { code: PG.checkViolation, constraint: 'matches_completed_fields' },
    );
  });

  it('defers current_match_id until commit, then enforces it', async () => {
    const c = await h.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `INSERT INTO match_streams (id, public_id, stream_instance_id, current_match_id)
         VALUES ($1, $2, $3, $4)`,
        [randomUUID(), `t-${randomUUID().slice(0, 8)}`, randomUUID(), randomUUID()],
      );
      await expectPgError(c.query('COMMIT'), {
        code: PG.foreignKeyViolation,
        constraint: 'match_streams_current_match_fk',
      });
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      c.release();
    }
  });

  it("rejects pointing a stream's current match at another stream's match", async () => {
    const a = await createFixture(h.pool);
    const b = await createFixture(h.pool);
    await expectPgError(
      h.pool.query('UPDATE match_streams SET current_match_id = $1 WHERE id = $2', [
        b.matchId,
        a.streamId,
      ]),
      { code: PG.foreignKeyViolation, constraint: 'match_streams_current_match_fk' },
    );
  });

  it('rejects a second innings with the same number and an innings-2 row without target', async () => {
    const fx = await createFixture(h.pool);
    await expectPgError(
      insertRow(h.pool, 'innings', {
        id: randomUUID(),
        match_id: fx.matchId,
        innings_no: 1,
        batting_team_id: fx.teamB,
        bowling_team_id: fx.teamA,
      }),
      { code: PG.uniqueViolation, constraint: 'innings_match_no_uq' },
    );
    await expectPgError(
      insertRow(h.pool, 'innings', {
        id: randomUUID(),
        match_id: fx.matchId,
        innings_no: 2,
        batting_team_id: fx.teamB,
        bowling_team_id: fx.teamA,
      }),
      { code: PG.checkViolation, constraint: 'innings_target' },
    );
  });
});

describe('prediction windows, predictions and results', () => {
  it('allows only one open window per match', async () => {
    const fx = await createFixture(h.pool);
    await newOver(fx, 0);
    await expectPgError(newOver(fx, 1), {
      code: PG.uniqueViolation,
      constraint: 'overs_one_open_per_match',
    });
    await expect(newOver(fx, 2, 'locked')).resolves.toBeDefined();
  });

  it('rejects a duplicate prediction for the same user and window', async () => {
    const fx = await createFixture(h.pool);
    const over = await newOver(fx, 0);
    const u = await newUser();
    const p = {
      user_id: u.id,
      match_id: fx.matchId,
      over_id: over.id,
      innings_no: 1,
      over_index: 0,
      bucket: '6-10',
    };
    await insertRow(h.pool, 'predictions', { id: randomUUID(), ...p });
    await expectPgError(
      insertRow(h.pool, 'predictions', { id: randomUUID(), ...p, bucket: '11+' }),
      {
        code: PG.uniqueViolation,
        constraint: 'predictions_user_over_uq',
      },
    );
  });

  it('rejects a prediction whose window belongs to another match (composite FK)', async () => {
    const a = await createFixture(h.pool);
    const b = await createFixture(h.pool);
    const overB = await newOver(b, 0);
    const u = await newUser();
    await expectPgError(
      insertRow(h.pool, 'predictions', {
        id: randomUUID(),
        user_id: u.id,
        match_id: a.matchId,
        over_id: overB.id,
        innings_no: 1,
        over_index: 0,
        bucket: '0-5',
      }),
      { code: PG.foreignKeyViolation, constraint: 'predictions_over_match_fk' },
    );
  });

  it('rejects an invalid bucket', async () => {
    const fx = await createFixture(h.pool);
    const over = await newOver(fx, 0);
    const u = await newUser();
    await expectPgError(
      insertRow(h.pool, 'predictions', {
        id: randomUUID(),
        user_id: u.id,
        match_id: fx.matchId,
        over_id: over.id,
        innings_no: 1,
        over_index: 0,
        bucket: '5-10',
      }),
      { code: PG.checkViolation, constraint: 'predictions_bucket' },
    );
  });

  it('stores at most one result per prediction with consistent points', async () => {
    const fx = await createFixture(h.pool);
    const over = await newOver(fx, 0);
    const u = await newUser();
    const pid = randomUUID();
    await insertRow(h.pool, 'predictions', {
      id: pid,
      user_id: u.id,
      match_id: fx.matchId,
      over_id: over.id,
      innings_no: 1,
      over_index: 0,
      bucket: '6-10',
    });
    await insertRow(h.pool, 'prediction_results', {
      prediction_id: pid,
      actual_runs: 9,
      actual_bucket: '6-10',
      points: 10,
      outcome: 'exact',
    });
    await expectPgError(
      insertRow(h.pool, 'prediction_results', {
        prediction_id: pid,
        actual_runs: 9,
        actual_bucket: '6-10',
        points: 10,
        outcome: 'exact',
      }),
      { code: PG.uniqueViolation },
    );
  });

  it('rejects inconsistent result points and leaderboard totals', async () => {
    const fx = await createFixture(h.pool);
    const over = await newOver(fx, 0);
    const u = await newUser();
    const pid = randomUUID();
    await insertRow(h.pool, 'predictions', {
      id: pid,
      user_id: u.id,
      match_id: fx.matchId,
      over_id: over.id,
      innings_no: 1,
      over_index: 0,
      bucket: '0-5',
    });
    await expectPgError(
      insertRow(h.pool, 'prediction_results', {
        prediction_id: pid,
        actual_runs: 9,
        actual_bucket: '6-10',
        points: 10,
        outcome: 'adjacent',
      }),
      { code: PG.checkViolation, constraint: 'prediction_results_outcome_points' },
    );
    await expectPgError(
      insertRow(h.pool, 'leaderboard_entries', {
        match_id: fx.matchId,
        user_id: u.id,
        points: 7,
        exact_count: 0,
        adjacent_count: 2,
        settled_count: 2,
      }),
      { code: PG.checkViolation, constraint: 'leaderboard_points_consistent' },
    );
  });
});

describe('chat, moderation, outbox', () => {
  it('requires chat_seq exactly for published messages and keeps it unique per stream', async () => {
    const fx = await createFixture(h.pool);
    const u = await newUser();
    const base = { stream_id: fx.streamId, match_id: fx.matchId, user_id: u.id, text: 'Shot!' };
    await insertRow(h.pool, 'chat_messages', { ...base, status: 'published', chat_seq: 1 });
    await expectPgError(
      insertRow(h.pool, 'chat_messages', { ...base, status: 'published', chat_seq: 1 }),
      {
        code: PG.uniqueViolation,
        constraint: 'chat_messages_stream_seq_uq',
      },
    );
    await expectPgError(insertRow(h.pool, 'chat_messages', { ...base, status: 'published' }), {
      code: PG.checkViolation,
      constraint: 'chat_messages_seq_when_published',
    });
    await expect(
      insertRow(h.pool, 'chat_messages', { ...base, status: 'blocked' }),
    ).resolves.toBeDefined();
  });

  it('rejects empty or over-long chat text and duplicate idempotency keys', async () => {
    const fx = await createFixture(h.pool);
    const u = await newUser();
    const base = { stream_id: fx.streamId, match_id: fx.matchId, user_id: u.id, status: 'blocked' };
    await expectPgError(insertRow(h.pool, 'chat_messages', { ...base, text: '' }), {
      code: PG.checkViolation,
      constraint: 'chat_messages_text_len',
    });
    await expectPgError(insertRow(h.pool, 'chat_messages', { ...base, text: 'x'.repeat(281) }), {
      code: PG.checkViolation,
      constraint: 'chat_messages_text_len',
    });
    const key = randomUUID();
    await insertRow(h.pool, 'chat_messages', { ...base, text: 'a', idempotency_key: key });
    await expectPgError(
      insertRow(h.pool, 'chat_messages', { ...base, text: 'b', idempotency_key: key }),
      { code: PG.uniqueViolation, constraint: 'chat_messages_user_idem_uq' },
    );
  });

  it('rejects a moderation source outside lexicon/llm/fallback (no recheck path)', async () => {
    const fx = await createFixture(h.pool);
    const u = await newUser();
    const m = await insertRow(h.pool, 'chat_messages', {
      stream_id: fx.streamId,
      match_id: fx.matchId,
      user_id: u.id,
      text: 'hi',
      status: 'blocked',
    });
    await expectPgError(
      insertRow(h.pool, 'moderation_results', {
        message_id: (m.rows[0] as { id: number }).id,
        decision: 'block',
        source: 'recheck',
        latency_ms: 3,
      }),
      { code: PG.checkViolation, constraint: 'moderation_source' },
    );
  });

  it('requires lease fields exactly when an outbox row is leased; dedupe keys are unique', async () => {
    const key = `commentary:${randomUUID()}`;
    await insertRow(h.pool, 'outbox_events', { type: 'commentary', dedupe_key: key, payload: {} });
    await expectPgError(
      insertRow(h.pool, 'outbox_events', { type: 'commentary', dedupe_key: key, payload: {} }),
      { code: PG.uniqueViolation },
    );
    await expectPgError(
      insertRow(h.pool, 'outbox_events', {
        type: 'commentary',
        dedupe_key: `${key}:2`,
        payload: {},
        status: 'leased',
      }),
      { code: PG.checkViolation, constraint: 'outbox_lease_shape' },
    );
  });

  it('rejects non-https push endpoints', async () => {
    await expectPgError(
      insertRow(h.pool, 'push_subscriptions', {
        id: randomUUID(),
        endpoint: 'http://169.254.169.254/latest',
        p256dh: 'k',
        auth: 'a',
      }),
      { code: PG.checkViolation, constraint: 'push_endpoint_https' },
    );
  });
});
