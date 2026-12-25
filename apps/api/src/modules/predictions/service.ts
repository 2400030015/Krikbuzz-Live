import type pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import type {
  Bucket,
  EligibleWindow,
  LeaderboardResponse,
  LeaderboardRow,
  MyPrediction,
  MyPredictionsResponse,
  Prediction,
  PredictionBody,
} from '@krikbuzz/shared';
import { withTransaction } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';

type Queryable = pg.Pool | pg.ClientBase;
const SNAPSHOT = { isolation: 'repeatable read', readOnly: true } as const;
const MY_PREDICTIONS_LIMIT = 50;

const notFound = (id: string) => new HttpError(404, 'MATCH_NOT_FOUND', `Match ${id} not found`);

interface StreamRef {
  id: string;
  current_match_id: string | null;
}

async function streamOf(
  c: Queryable,
  publicId: string,
  lock: '' | 'FOR SHARE',
): Promise<StreamRef> {
  const r = await c.query<StreamRef>(
    `SELECT id, current_match_id FROM match_streams WHERE public_id = $1 ${lock}`,
    [publicId],
  );
  const s = r.rows[0];
  if (s === undefined) throw notFound(publicId);
  return s;
}

/** The match's open window, i.e. the next over to be bowled (at most one, I-17). */
export async function eligibleWindow(
  c: Queryable,
  matchId: string | null,
): Promise<EligibleWindow | null> {
  const r = await c.query<{ id: string; innings_no: 1 | 2; over_index: number; cycle_no: number }>(
    `SELECT o.id, o.innings_no, o.over_index, m.cycle_no
       FROM overs o JOIN matches m ON m.id = o.match_id
      WHERE o.match_id = $1 AND o.status = 'open'`,
    [matchId],
  );
  const w = r.rows[0];
  return w === undefined
    ? null
    : { cycle: w.cycle_no, innings: w.innings_no, over: w.over_index, windowId: w.id };
}

interface PredictionRow {
  id: string;
  innings_no: 1 | 2;
  over_index: number;
  bucket: Bucket;
  created_at: Date;
}

const view = (
  p: PredictionRow,
  matchId: string,
  cycle: number,
  status: Prediction['status'],
): Prediction => ({
  id: p.id,
  matchId,
  cycle,
  innings: p.innings_no,
  over: p.over_index,
  bucket: p.bucket,
  status,
  createdAt: p.created_at.toISOString(),
});

/**
 * Submission transaction (plan §10.3). Every delivery takes FOR UPDATE on the stream row,
 * so while this transaction holds FOR SHARE no ball can lock, void or roll over the window.
 *
 * The lock is a separate first statement on purpose: a locking SELECT that also joins
 * `matches` would, after waiting for a cycle rollover, re-check the join against the old
 * match row and return nothing. Statements after the lock take a fresh snapshot.
 */
export async function submitPrediction(
  pool: pg.Pool,
  publicId: string,
  userId: string,
  body: PredictionBody,
): Promise<Prediction> {
  return withTransaction(pool, async (c) => {
    const s = await streamOf(c, publicId, 'FOR SHARE');
    const m = await c.query<{ cycle_no: number }>('SELECT cycle_no FROM matches WHERE id = $1', [
      s.current_match_id,
    ]);
    const cycle = m.rows[0]?.cycle_no;
    const eligible = await eligibleWindow(c, s.current_match_id);
    if (body.cycle !== undefined && body.cycle !== cycle) {
      throw new HttpError(409, 'STALE_CYCLE', 'A new match has started', {
        cycle: cycle ?? null,
        eligible,
      });
    }
    if (eligible === null) {
      throw new HttpError(409, 'OVER_NOT_ELIGIBLE', 'No over can be predicted right now', {
        eligible,
      });
    }
    const asked = body.innings * 20 + body.over;
    const open = eligible.innings * 20 + eligible.over;
    if (asked < open) {
      throw new HttpError(409, 'OVER_LOCKED', 'That over has already started', { eligible });
    }
    if (asked > open) {
      throw new HttpError(409, 'OVER_NOT_ELIGIBLE', 'Only the next over can be predicted', {
        eligible,
      });
    }
    const ins = await c.query<PredictionRow>(
      `INSERT INTO predictions (id, user_id, match_id, over_id, innings_no, over_index, bucket)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, over_id) DO NOTHING
       RETURNING id, innings_no, over_index, bucket, created_at`,
      [
        uuidv7(),
        userId,
        s.current_match_id,
        eligible.windowId,
        eligible.innings,
        eligible.over,
        body.bucket,
      ],
    );
    const created = ins.rows[0];
    if (created !== undefined) return view(created, publicId, eligible.cycle, 'pending');
    const old = await c.query<PredictionRow>(
      `SELECT id, innings_no, over_index, bucket, created_at FROM predictions
        WHERE user_id = $1 AND over_id = $2`,
      [userId, eligible.windowId],
    );
    const existing = old.rows[0];
    if (existing === undefined) throw new Error('prediction conflict without an existing row');
    throw new HttpError(409, 'ALREADY_PREDICTED', 'You have already predicted this over', {
      prediction: view(existing, publicId, eligible.cycle, 'pending'),
    });
  });
}

interface MyRow extends PredictionRow {
  cycle_no: number;
  points: number | null;
  outcome: 'exact' | 'adjacent' | 'miss' | 'void' | null;
  actual_runs: number | null;
  actual_bucket: Bucket | null;
}

/** The user's latest predictions (newest first, any cycle unless filtered) and the open window. */
export async function myPredictions(
  pool: pg.Pool,
  publicId: string,
  userId: string,
  cycle: number | undefined,
): Promise<MyPredictionsResponse> {
  return withTransaction(
    pool,
    async (c) => {
      const s = await streamOf(c, publicId, '');
      const r = await c.query<MyRow>(
        `SELECT p.id, p.innings_no, p.over_index, p.bucket, p.created_at, m.cycle_no,
                pr.points, pr.outcome, pr.actual_runs, pr.actual_bucket
           FROM predictions p JOIN matches m ON m.id = p.match_id
           LEFT JOIN prediction_results pr ON pr.prediction_id = p.id
          WHERE p.user_id = $1 AND m.stream_id = $2 AND ($3::int IS NULL OR m.cycle_no = $3)
          ORDER BY m.cycle_no DESC, p.innings_no DESC, p.over_index DESC
          LIMIT $4`,
        [userId, s.id, cycle ?? null, MY_PREDICTIONS_LIMIT],
      );
      const predictions = r.rows.map((p): MyPrediction => {
        const status = p.outcome === null ? 'pending' : p.outcome === 'void' ? 'void' : 'settled';
        return {
          ...view(p, publicId, p.cycle_no, status),
          result:
            p.outcome === null
              ? null
              : {
                  points: p.points ?? 0,
                  outcome: p.outcome,
                  runs: p.actual_runs,
                  bucket: p.actual_bucket,
                },
        };
      });
      return { predictions, eligible: await eligibleWindow(c, s.current_match_id) };
    },
    SNAPSHOT,
  );
}

interface RankRow {
  rank: number;
  user_id: string;
  name: string;
  points: number;
  exact_count: number;
  adjacent_count: number;
  settled_count: number;
}

/** Points, then exact hits, then who reached the total first; full ties share a rank (§8.8). */
const RANKED = `SELECT (rank() OVER (ORDER BY l.points DESC, l.exact_count DESC, l.last_scored_seq ASC))::int AS rank,
         l.user_id, u.name, l.points, l.exact_count, l.adjacent_count, l.settled_count
    FROM leaderboard_entries l JOIN users u ON u.id = l.user_id
   WHERE l.match_id = $1`;

export async function topOfLeaderboard(
  c: Queryable,
  matchId: string,
  limit: number,
): Promise<LeaderboardRow[]> {
  const r = await c.query<RankRow>(
    `SELECT * FROM (${RANKED}) x ORDER BY rank, name, user_id LIMIT $2`,
    [matchId, limit],
  );
  return r.rows.map((x) => ({
    rank: x.rank,
    userId: x.user_id,
    name: x.name,
    points: x.points,
    exact: x.exact_count,
    adjacent: x.adjacent_count,
    settled: x.settled_count,
  }));
}

export async function leaderboard(
  pool: pg.Pool,
  publicId: string,
  opts: { cycle: number | undefined; limit: number; userId: string | null },
): Promise<LeaderboardResponse> {
  return withTransaction(
    pool,
    async (c) => {
      const s = await streamOf(c, publicId, '');
      const m = await c.query<{ id: string; cycle_no: number; version: number }>(
        `SELECT m.id, m.cycle_no,
                COALESCE((SELECT max(settled_at_seq) FROM overs WHERE match_id = m.id), 0) AS version
           FROM matches m
          WHERE m.stream_id = $1 AND CASE WHEN $2::int IS NULL THEN m.id = $3 ELSE m.cycle_no = $2 END`,
        [s.id, opts.cycle ?? null, s.current_match_id],
      );
      const match = m.rows[0];
      if (match === undefined) throw notFound(publicId);
      const rows = await topOfLeaderboard(c, match.id, opts.limit);
      const mine =
        opts.userId === null
          ? undefined
          : (
              await c.query<{ rank: number; points: number }>(
                `SELECT rank, points FROM (${RANKED}) x WHERE user_id = $2`,
                [match.id, opts.userId],
              )
            ).rows[0];
      return {
        leaderboard: rows,
        cycle: match.cycle_no,
        leaderboardVersion: match.version,
        ...(mine === undefined ? {} : { me: { rank: mine.rank, points: mine.points } }),
      };
    },
    SNAPSHOT,
  );
}
