import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import { scorePrediction, type Bucket } from '@krikbuzz/shared';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import {
  commitDelivery,
  ensureCycle,
  type CommittedDelivery,
} from '../../src/modules/sim/commit.js';
import { openTestDb } from '../helpers/db.js';
import { createStream, isContiguous, projectionMismatches, streamSeqs } from '../helpers/sim.js';

let h: DbHandle;
beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
});
afterAll(async () => {
  await h.close();
});

async function createUser(tag: string): Promise<string> {
  const id = uuidv7();
  await h.pool.query(
    `INSERT INTO users (id, email, name, password_hash, role) VALUES ($1, $2, $3, 'x', 'fan')`,
    [id, `${tag}-${id}@example.com`, tag],
  );
  return id;
}

async function openWindow(matchId: string) {
  const r = await h.pool.query<{
    id: string;
    innings_no: number;
    over_index: number;
    opened_at_seq: number | null;
  }>(
    `SELECT id, innings_no, over_index, opened_at_seq FROM overs WHERE match_id = $1 AND status = 'open'`,
    [matchId],
  );
  expect(r.rows.length).toBeLessThanOrEqual(1);
  return r.rows[0];
}

async function predict(
  userId: string,
  matchId: string,
  w: { id: string; innings_no: number; over_index: number },
  bucket: Bucket,
) {
  await h.pool.query(
    `INSERT INTO predictions (id, user_id, match_id, over_id, innings_no, over_index, bucket)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (user_id, over_id) DO NOTHING`,
    [uuidv7(), userId, matchId, w.id, w.innings_no, w.over_index, bucket],
  );
}

describe('IT-08 / IT-22: innings and cycle transitions with prediction windows', () => {
  it('plays a full cycle: windows lock, settle exactly once, void at innings end; next cycle opens in the final ball transaction', async () => {
    const { streamId } = await createStream(h.pool);
    const match1 = await ensureCycle(h.pool, streamId);
    const u1 = await createUser('u1');
    const u2 = await createUser('u2');

    // Window (1,0) exists before the first ball.
    const first = await openWindow(match1);
    expect(first).toMatchObject({ innings_no: 1, over_index: 0, opened_at_seq: null });

    let last: CommittedDelivery | undefined;
    let innings1LastSeq: number | null = null;
    for (let i = 0; i < 400; i++) {
      const w = await openWindow(match1);
      if (w !== undefined) {
        await predict(u1, match1, w, '0-5');
        await predict(u2, match1, w, '6-10');
      }
      last = await commitDelivery(h.pool, streamId, { source: 'admin' });
      if (last.inningsEnded && innings1LastSeq === null) innings1LastSeq = last.seq;
      if (last.matchEnded) break;
    }
    if (last?.matchEnded !== true || last.nextMatchId === null)
      throw new Error('match did not finish in 400 deliveries');
    expect(isContiguous(await streamSeqs(h.pool, streamId))).toBe(true);

    // Match 1 completed with a result; stream points at match 2 (cycle 2).
    const m1 = await h.pool.query<{
      status: string;
      result_text: string;
      completed_at: Date | null;
      last_seq: number;
    }>('SELECT status, result_text, completed_at, last_seq FROM matches WHERE id = $1', [match1]);
    expect(m1.rows[0]).toMatchObject({ status: 'completed', last_seq: last.seq });
    expect(m1.rows[0]?.result_text).toMatch(/won by \d+ (run|wicket)s?|Match tied/);
    const s = await h.pool.query<{
      current_match_id: string;
      next_cycle_no: number;
      last_seq: number;
    }>('SELECT current_match_id, next_cycle_no, last_seq FROM match_streams WHERE id = $1', [
      streamId,
    ]);
    expect(s.rows[0]).toEqual({
      current_match_id: last.nextMatchId,
      next_cycle_no: 3,
      last_seq: last.seq,
    });

    // IT-22: the new cycle's innings 1 and window (1,0) were created by the final ball's transaction.
    const m2 = await h.pool.query<{ cycle_no: number; status: string }>(
      'SELECT cycle_no, status FROM matches WHERE id = $1',
      [last.nextMatchId],
    );
    expect(m2.rows[0]).toEqual({ cycle_no: 2, status: 'live' });
    const w20 = await openWindow(last.nextMatchId);
    expect(w20).toMatchObject({ innings_no: 1, over_index: 0, opened_at_seq: last.seq });
    // A prediction for it succeeds before the next tick, and the next delivery locks it.
    if (w20 === undefined) throw new Error('window (1,0) missing');
    await predict(u1, last.nextMatchId, w20, '6-10');
    await commitDelivery(h.pool, streamId, { source: 'admin' });
    const locked = await h.pool.query<{ status: string }>(
      'SELECT status FROM overs WHERE id = $1',
      [w20.id],
    );
    expect(locked.rows[0]?.status).toBe('locked');

    // Innings 2's window (2,0) opened in innings 1's final ball transaction.
    const w2 = await h.pool.query<{ opened_at_seq: number }>(
      `SELECT opened_at_seq FROM overs WHERE match_id = $1 AND innings_no = 2 AND over_index = 0`,
      [match1],
    );
    expect(w2.rows[0]?.opened_at_seq).toBe(innings1LastSeq);

    // No open windows remain in the completed match; void windows carry void results only.
    const statuses = await h.pool.query<{ status: string; n: number }>(
      'SELECT status, count(*)::int AS n FROM overs WHERE match_id = $1 GROUP BY status',
      [match1],
    );
    const byStatus = Object.fromEntries(statuses.rows.map((r) => [r.status, r.n]));
    expect(byStatus.open).toBeUndefined();
    expect(byStatus.locked).toBeUndefined();
    expect(byStatus.settled).toBeGreaterThan(20);

    // Every settled window: runs = Σ balls of that over; bucket matches.
    const overs = await h.pool.query<{
      id: string;
      innings_no: number;
      over_index: number;
      runs: number;
      actual_bucket: Bucket;
      status: string;
      ball_runs: number;
    }>(
      `SELECT o.id, o.innings_no, o.over_index, o.runs, o.actual_bucket, o.status,
              COALESCE((SELECT sum(b.total_runs) FROM balls b WHERE b.match_id = o.match_id
                         AND b.innings_no = o.innings_no AND b.over_index = o.over_index), 0)::int AS ball_runs
         FROM overs o WHERE o.match_id = $1`,
      [match1],
    );
    for (const o of overs.rows) {
      expect(o.runs).toBe(o.ball_runs);
      if (o.status === 'settled')
        expect(o.actual_bucket).toBe(o.runs <= 5 ? '0-5' : o.runs <= 10 ? '6-10' : '11+');
    }

    // Results: one per prediction; void windows → 'void', 0 points.
    const results = await h.pool.query<{
      user_id: string;
      bucket: Bucket;
      status: string;
      actual_bucket: Bucket | null;
      points: number;
      outcome: string;
    }>(
      `SELECT p.user_id, p.bucket, o.status, o.actual_bucket, r.points, r.outcome
         FROM predictions p JOIN overs o ON o.id = p.over_id
         LEFT JOIN prediction_results r ON r.prediction_id = p.id
        WHERE p.match_id = $1`,
      [match1],
    );
    for (const r of results.rows) {
      if (r.status === 'void') expect(r).toMatchObject({ points: 0, outcome: 'void' });
      else if (r.actual_bucket !== null)
        expect({ points: r.points, outcome: r.outcome }).toEqual(
          scorePrediction(r.bucket, r.actual_bucket),
        );
    }

    // Leaderboard = Σ of settled results per user; isolated per match.
    for (const u of [u1, u2]) {
      const mine = results.rows.filter((r) => r.user_id === u && r.status === 'settled');
      const lb = await h.pool.query<{
        points: number;
        exact_count: number;
        adjacent_count: number;
        settled_count: number;
      }>(
        'SELECT points, exact_count, adjacent_count, settled_count FROM leaderboard_entries WHERE match_id = $1 AND user_id = $2',
        [match1, u],
      );
      expect(lb.rows[0]).toEqual({
        points: mine.reduce((a, r) => a + r.points, 0),
        exact_count: mine.filter((r) => r.outcome === 'exact').length,
        adjacent_count: mine.filter((r) => r.outcome === 'adjacent').length,
        settled_count: mine.length,
      });
    }
    const lb2 = await h.pool.query('SELECT 1 FROM leaderboard_entries WHERE match_id = $1', [
      last.nextMatchId,
    ]);
    expect(lb2.rowCount).toBe(0);

    // Projections of both innings equal a rebuild from balls.
    const inn = await h.pool.query<{ id: string }>('SELECT id FROM innings WHERE match_id = $1', [
      match1,
    ]);
    expect(inn.rows).toHaveLength(2);
    for (const { id } of inn.rows) expect(await projectionMismatches(h.pool, id)).toEqual([]);
  }, 180_000);

  it('an innings ending mid-over voids the already-open next window and its predictions (0 points, no settled count)', async () => {
    const { streamId } = await createStream(h.pool);
    const match = await ensureCycle(h.pool, streamId);
    const u = await createUser('void');
    // 6 forced wickets complete over 0; over 1's first delivery opens window (1,2).
    for (let i = 0; i < 7; i++)
      await commitDelivery(h.pool, streamId, { source: 'admin', outcome: 'W' });
    const w = await openWindow(match);
    expect(w).toMatchObject({ innings_no: 1, over_index: 2 });
    if (w === undefined) throw new Error('no open window');
    await predict(u, match, w, '0-5');
    // Wickets 8–10 end innings 1 at 1.4, before over 2 starts.
    let ended = false;
    for (let i = 0; i < 3; i++)
      ended = (await commitDelivery(h.pool, streamId, { source: 'admin', outcome: 'W' }))
        .inningsEnded;
    expect(ended).toBe(true);
    const o = await h.pool.query<{ status: string }>('SELECT status FROM overs WHERE id = $1', [
      w.id,
    ]);
    expect(o.rows[0]?.status).toBe('void');
    const r = await h.pool.query<{ points: number; outcome: string; actual_bucket: string | null }>(
      'SELECT r.points, r.outcome, r.actual_bucket FROM prediction_results r JOIN predictions p ON p.id = r.prediction_id WHERE p.over_id = $1',
      [w.id],
    );
    expect(r.rows).toEqual([{ points: 0, outcome: 'void', actual_bucket: null }]);
    const lb = await h.pool.query(
      'SELECT 1 FROM leaderboard_entries WHERE match_id = $1 AND user_id = $2',
      [match, u],
    );
    expect(lb.rowCount).toBe(0);
    // Over 1 (locked, 4 legal balls) was settled at the innings end; innings 2 window (2,0) is open.
    const o1 = await h.pool.query<{ status: string; legal_balls: number }>(
      `SELECT status, legal_balls FROM overs WHERE match_id = $1 AND innings_no = 1 AND over_index = 1`,
      [match],
    );
    expect(o1.rows[0]).toEqual({ status: 'settled', legal_balls: 4 });
    expect(await openWindow(match)).toMatchObject({ innings_no: 2, over_index: 0 });
  }, 60_000);
});
