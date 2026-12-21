/**
 * The only code that inserts balls (plan §7.3). One transaction per delivery, locks taken
 * in the global order of §6.4: match_streams → matches → innings → overs →
 * predictions / prediction_results → leaderboard_entries.
 */
import { randomInt } from 'node:crypto';
import type pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import {
  RNG_TAG,
  SEED_TEAMS,
  bucketOf,
  ensureBowler,
  generateOutcome,
  applyDelivery,
  matchResult,
  rebuildInnings,
  resultText,
  rngFor,
  startInnings,
  toss,
  type BallFacts,
  type DeliveryResult,
  type InningsState,
  type OutcomeCategory,
  type SimulateBody,
} from '@krikbuzz/shared';
import { withTransaction } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { infoOf, loadTeams } from './teams.js';

/** A ticker whose epoch is stale: another leader has taken over. Never retried. */
export class FencingError extends Error {
  readonly code = 'FENCED';
  constructor(expected: number, actual: number) {
    super(`simulator epoch ${String(expected)} is stale (stream is at ${String(actual)})`);
    this.name = 'FencingError';
  }
}

export interface CommitOptions {
  source: 'ticker' | 'admin';
  /** Required for the ticker: the fencing epoch acquired with leadership. */
  epoch?: number;
  /** Admin-forced outcome for this delivery (plan §8.11, I-09). */
  outcome?: SimulateBody['outcome'];
}

export interface CommittedDelivery {
  streamId: string;
  seq: number;
  ballId: number;
  matchId: string;
  inningsId: string;
  cycleNo: number;
  inningsEnded: boolean;
  matchEnded: boolean;
  /** Set when this ball completed the match and created the next cycle. */
  nextMatchId: string | null;
  /** Wall-clock time right after COMMIT returned. */
  committedAt: Date;
}

export const BALL_NOTIFY_CHANNEL = 'krikbuzz_balls';

const FORCED: Record<NonNullable<SimulateBody['outcome']>, OutcomeCategory> = {
  '0': 'dot',
  '1': 'r1',
  '2': 'r2',
  '3': 'r3',
  '4': 'r4',
  '6': 'r6',
  W: 'wicket',
  Wd: 'wide',
  Nb: 'no_ball',
  B: 'bye',
  Lb: 'leg_bye',
};

interface StreamRow {
  id: string;
  last_seq: number;
  simulator_epoch: number;
  current_match_id: string | null;
  next_cycle_no: number;
}

interface MatchRow {
  id: string;
  cycle_no: number;
  seed: number;
  team_a_id: string;
  team_b_id: string;
  status: 'live' | 'completed';
}

interface InningsRow {
  id: string;
  innings_no: 1 | 2;
  batting_team_id: string;
  bowling_team_id: string;
  target: number | null;
  runs: number;
  wickets: number;
  legal_balls: number;
  delivery_index: number;
  striker_id: string | null;
  non_striker_id: string | null;
  next_batting_order: number;
  free_hit_pending: boolean;
}

/** Per-process cache of the live innings state, valid while (innings, last_seq) match. */
const liveCache = new Map<string, { inningsId: string; lastSeq: number; state: InningsState }>();

/** For tests: forget cached live state (simulates a process restart). */
export function clearLiveStateCache(): void {
  liveCache.clear();
}

export const BALL_COLUMNS = `id, seq, innings_no, over_index, ball_in_over, delivery_in_over, batter_id,
  non_striker_id, bowler_id, runs_bat, extra_type, extra_runs, total_runs, is_legal, is_free_hit,
  is_wicket, wicket_kind, dismissed_id, fielder_id, bowler_credited, team_runs_after,
  team_wickets_after, team_legal_balls_after, batter_runs_after, batter_balls_after,
  bowler_runs_after, bowler_wickets_after, bowler_legal_balls_after, target, outcome_code`;

export interface BallRow {
  id: number;
  seq: number;
  innings_no: 1 | 2;
  over_index: number;
  ball_in_over: number;
  delivery_in_over: number;
  batter_id: string;
  non_striker_id: string;
  bowler_id: string;
  runs_bat: number;
  extra_type: BallFacts['extraType'];
  extra_runs: number;
  total_runs: number;
  is_legal: boolean;
  is_free_hit: boolean;
  is_wicket: boolean;
  wicket_kind: BallFacts['wicketKind'];
  dismissed_id: string | null;
  fielder_id: string | null;
  bowler_credited: boolean;
  team_runs_after: number;
  team_wickets_after: number;
  team_legal_balls_after: number;
  batter_runs_after: number;
  batter_balls_after: number;
  bowler_runs_after: number;
  bowler_wickets_after: number;
  bowler_legal_balls_after: number;
  target: number | null;
  outcome_code: string;
}

export function factsFromRow(r: BallRow, deliveryIndex: number): BallFacts {
  return {
    inningsNo: r.innings_no,
    deliveryIndex,
    overIndex: r.over_index,
    ballInOver: r.ball_in_over,
    deliveryInOver: r.delivery_in_over,
    batterId: r.batter_id,
    nonStrikerId: r.non_striker_id,
    bowlerId: r.bowler_id,
    runsBat: r.runs_bat,
    extraType: r.extra_type,
    extraRuns: r.extra_runs,
    totalRuns: r.total_runs,
    isLegal: r.is_legal,
    isFreeHit: r.is_free_hit,
    isWicket: r.is_wicket,
    wicketKind: r.wicket_kind,
    dismissedId: r.dismissed_id,
    fielderId: r.fielder_id,
    bowlerCredited: r.bowler_credited,
    teamRunsAfter: r.team_runs_after,
    teamWicketsAfter: r.team_wickets_after,
    teamLegalBallsAfter: r.team_legal_balls_after,
    batterRunsAfter: r.batter_runs_after,
    batterBallsAfter: r.batter_balls_after,
    bowlerRunsAfter: r.bowler_runs_after,
    bowlerWicketsAfter: r.bowler_wickets_after,
    bowlerLegalBallsAfter: r.bowler_legal_balls_after,
    target: r.target,
    outcomeCode: r.outcome_code,
  };
}

/**
 * Live-state loader (P4-T01): replays the innings' stored balls through the engine (which
 * re-checks every stored fact) and cross-checks the result against the `innings` row.
 */
async function loadLiveState(
  c: pg.ClientBase,
  stream: StreamRow,
  inn: InningsRow,
): Promise<InningsState> {
  const cached = liveCache.get(stream.id);
  if (cached?.inningsId === inn.id && cached.lastSeq === stream.last_seq) return cached.state;

  const teams = await loadTeams(c, [inn.batting_team_id, inn.bowling_team_id]);
  const balls = await c.query<BallRow>(
    `SELECT ${BALL_COLUMNS} FROM balls WHERE innings_id = $1 ORDER BY seq`,
    [inn.id],
  );
  const state = rebuildInnings(
    {
      inningsNo: inn.innings_no,
      battingTeam: infoOf(teams, inn.batting_team_id).team,
      bowlingTeam: infoOf(teams, inn.bowling_team_id).team,
      target: inn.target,
    },
    balls.rows.map((r, i) => factsFromRow(r, i + 1)),
  );
  const mismatch = (
    [
      ['runs', state.runs, inn.runs],
      ['wickets', state.wickets, inn.wickets],
      ['legal_balls', state.legalBalls, inn.legal_balls],
      ['delivery_index', state.deliveryIndex, inn.delivery_index],
      ['striker_id', state.strikerId, inn.striker_id],
      ['non_striker_id', state.nonStrikerId, inn.non_striker_id],
      ['next_batting_order', state.nextBattingOrder, inn.next_batting_order],
      ['free_hit_pending', state.freeHitPending, inn.free_hit_pending],
    ] as const
  ).find(([, a, b]) => a !== b);
  if (mismatch !== undefined) {
    throw new Error(
      `live state mismatch on innings ${inn.id}: ${mismatch[0]} replayed ${String(mismatch[1])}, stored ${String(mismatch[2])}`,
    );
  }
  return state;
}

/** Round-robin pairs over the seeded squads: cycle n plays pair (n − 1) mod pairs. */
async function pickTeams(c: pg.ClientBase, cycleNo: number): Promise<[string, string]> {
  const codes = SEED_TEAMS.map((t) => t.shortCode);
  const r = await c.query<{ id: string; short_code: string }>(
    `SELECT t.id, t.short_code FROM teams t
      WHERE t.short_code = ANY($1::text[])
        AND (SELECT count(*) FROM players p WHERE p.team_id = t.id) = 11`,
    [codes],
  );
  const ids = codes.flatMap((code) => r.rows.filter((x) => x.short_code === code).map((x) => x.id));
  if (ids.length < 2) throw new Error('at least two seeded teams are required (run db:seed)');
  const pairs: [string, string][] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) pairs.push([ids[i] as string, ids[j] as string]);
  }
  return pairs[(cycleNo - 1) % pairs.length] as [string, string];
}

async function insertInnings(
  c: pg.ClientBase,
  matchId: string,
  state: InningsState,
  openedAtSeq: number | null,
): Promise<string> {
  const inningsId = uuidv7();
  await c.query(
    `INSERT INTO innings (id, match_id, innings_no, batting_team_id, bowling_team_id, target,
                          striker_id, non_striker_id, next_batting_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      inningsId,
      matchId,
      state.inningsNo,
      state.battingTeamId,
      state.bowlingTeamId,
      state.target,
      state.strikerId,
      state.nonStrikerId,
      state.nextBattingOrder,
    ],
  );
  for (const b of Object.values(state.batting)) {
    await c.query(
      'INSERT INTO batting_stats (innings_id, player_id, batting_position) VALUES ($1, $2, $3)',
      [inningsId, b.playerId, b.position],
    );
  }
  // The new innings' over 0 is the next eligible over (plan §10.2).
  await c.query(
    `INSERT INTO overs (id, match_id, innings_no, over_index, innings_id, status, opened_at_seq)
     VALUES ($1, $2, $3, 0, $4, 'open', $5)`,
    [uuidv7(), matchId, state.inningsNo, inningsId, openedAtSeq],
  );
  return inningsId;
}

/**
 * Creates the next cycle (new match, innings 1, window (1, 0)) for a stream whose row is
 * already locked FOR UPDATE by the caller. Returns the new match id.
 */
async function createCycle(
  c: pg.ClientBase,
  stream: StreamRow,
  openedAtSeq: number | null,
): Promise<{ matchId: string; cycleNo: number }> {
  const cycleNo = stream.next_cycle_no;
  const [aId, bId] = await pickTeams(c, cycleNo);
  const teams = await loadTeams(c, [aId, bId]);
  const a = infoOf(teams, aId).team;
  const b = infoOf(teams, bId).team;
  const seed = randomInt(2 ** 48 - 1);
  const t = toss(seed, a, b);
  const matchId = uuidv7();
  await c.query(
    `INSERT INTO matches (id, stream_id, cycle_no, team_a_id, team_b_id, batting_first_id,
                          toss_winner_id, seed)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [matchId, stream.id, cycleNo, aId, bId, t.battingFirstId, t.tossWinnerId, seed],
  );
  const [bat, bowl] = t.battingFirstId === aId ? [a, b] : [b, a];
  await insertInnings(
    c,
    matchId,
    startInnings({ inningsNo: 1, battingTeam: bat, bowlingTeam: bowl, target: null }),
    openedAtSeq,
  );
  await c.query(
    `UPDATE match_streams SET current_match_id = $2, next_cycle_no = next_cycle_no + 1
      WHERE id = $1`,
    [stream.id, matchId],
  );
  return { matchId, cycleNo };
}

async function lockStream(c: pg.ClientBase, streamId: string): Promise<StreamRow> {
  const r = await c.query<StreamRow>(
    `SELECT id, last_seq, simulator_epoch, current_match_id, next_cycle_no
       FROM match_streams WHERE id = $1 FOR UPDATE`,
    [streamId],
  );
  const row = r.rows[0];
  if (row === undefined) throw new Error(`stream ${streamId} not found`);
  return row;
}

/** Makes sure the stream has a live cycle (used at simulator start-up). */
export async function ensureCycle(pool: pg.Pool, streamId: string): Promise<string> {
  return withTransaction(pool, async (c) => {
    const stream = await lockStream(c, streamId);
    if (stream.current_match_id !== null) return stream.current_match_id;
    return (await createCycle(c, stream, null)).matchId;
  });
}

/** Voids every open window of a match; any predictions on them get a 0-point 'void' result. */
async function voidOpenWindows(c: pg.ClientBase, matchId: string): Promise<void> {
  await c.query(
    `WITH v AS (
       UPDATE overs SET status = 'void' WHERE match_id = $1 AND status = 'open' RETURNING id)
     INSERT INTO prediction_results (prediction_id, points, outcome)
     SELECT p.id, 0, 'void' FROM predictions p JOIN v ON p.over_id = v.id
     ON CONFLICT (prediction_id) DO NOTHING`,
    [matchId],
  );
}

/**
 * Settles a locked window exactly once (plan §10.4): the conditional status change makes a
 * repeat a no-op, the prediction_results key stops double results, and leaderboard
 * increments come only from rows actually inserted.
 */
async function settleWindow(
  c: pg.ClientBase,
  overId: string,
  matchId: string,
  runs: number,
  seq: number,
): Promise<void> {
  const bucket = bucketOf(runs);
  const u = await c.query(
    `UPDATE overs SET status = 'settled', actual_bucket = $2, settled_at_seq = $3
      WHERE id = $1 AND status = 'locked'`,
    [overId, bucket, seq],
  );
  if (u.rowCount === 0) return;
  await c.query(
    `WITH scored AS (
       SELECT p.id, p.user_id,
              abs(array_position(ARRAY['0-5','6-10','11+'], p.bucket)
                - array_position(ARRAY['0-5','6-10','11+'], $3::text)) AS d
         FROM predictions p WHERE p.over_id = $1),
     ins AS (
       INSERT INTO prediction_results (prediction_id, actual_runs, actual_bucket, points, outcome)
       SELECT id, $2, $3, CASE d WHEN 0 THEN 10 WHEN 1 THEN 3 ELSE 0 END,
              CASE d WHEN 0 THEN 'exact' WHEN 1 THEN 'adjacent' ELSE 'miss' END
         FROM scored
       ON CONFLICT (prediction_id) DO NOTHING
       RETURNING prediction_id, points, outcome)
     INSERT INTO leaderboard_entries
       (match_id, user_id, points, exact_count, adjacent_count, settled_count, last_scored_seq)
     SELECT $4, s.user_id, sum(ins.points)::int,
            (count(*) FILTER (WHERE ins.outcome = 'exact'))::int,
            (count(*) FILTER (WHERE ins.outcome = 'adjacent'))::int,
            count(*)::int, $5
       FROM ins JOIN scored s ON s.id = ins.prediction_id
      GROUP BY s.user_id
     ON CONFLICT (match_id, user_id) DO UPDATE SET
       points = leaderboard_entries.points + EXCLUDED.points,
       exact_count = leaderboard_entries.exact_count + EXCLUDED.exact_count,
       adjacent_count = leaderboard_entries.adjacent_count + EXCLUDED.adjacent_count,
       settled_count = leaderboard_entries.settled_count + EXCLUDED.settled_count,
       last_scored_seq = EXCLUDED.last_scored_seq,
       updated_at = now()`,
    [overId, runs, bucket, matchId, seq],
  );
}

async function writeProjections(
  c: pg.ClientBase,
  inningsId: string,
  r: DeliveryResult,
  seq: number,
): Promise<void> {
  const s = r.state;
  await c.query(
    `UPDATE innings SET runs = $2, wickets = $3, legal_balls = $4, delivery_index = $5,
            striker_id = $6, non_striker_id = $7, current_bowler_id = $8,
            previous_over_bowler_id = $9, next_batting_order = $10, free_hit_pending = $11,
            partnership_runs = $12, partnership_balls = $13, wides = $14, no_balls = $15,
            byes = $16, leg_byes = $17, status = $18, end_reason = $19,
            completed_at = CASE WHEN $18 = 'completed' THEN clock_timestamp() END
      WHERE id = $1`,
    [
      inningsId,
      s.runs,
      s.wickets,
      s.legalBalls,
      s.deliveryIndex,
      s.strikerId,
      s.nonStrikerId,
      s.currentBowlerId,
      s.previousOverBowlerId,
      s.nextBattingOrder,
      s.freeHitPending,
      s.partnershipRuns,
      s.partnershipBalls,
      s.wides,
      s.noBalls,
      s.byes,
      s.legByes,
      s.status,
      s.endReason,
    ],
  );
  for (const b of r.delta.batters) {
    await c.query(
      `INSERT INTO batting_stats (innings_id, player_id, batting_position, runs, balls, fours,
                                  sixes, dots, is_out, dismissal_kind, dismissed_by_bowler_id, out_at_seq)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (innings_id, player_id) DO UPDATE SET
         runs = EXCLUDED.runs, balls = EXCLUDED.balls, fours = EXCLUDED.fours,
         sixes = EXCLUDED.sixes, dots = EXCLUDED.dots, is_out = EXCLUDED.is_out,
         dismissal_kind = EXCLUDED.dismissal_kind,
         dismissed_by_bowler_id = EXCLUDED.dismissed_by_bowler_id,
         out_at_seq = COALESCE(batting_stats.out_at_seq, EXCLUDED.out_at_seq)`,
      [
        inningsId,
        b.playerId,
        b.position,
        b.runs,
        b.balls,
        b.fours,
        b.sixes,
        b.dots,
        b.isOut,
        b.dismissalKind,
        b.dismissedByBowlerId,
        b.isOut ? seq : null,
      ],
    );
  }
  const w = r.delta.bowler;
  await c.query(
    `INSERT INTO bowling_stats (innings_id, player_id, legal_balls, runs_conceded, wickets, wides,
                                no_balls, dots, maidens, fours, sixes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (innings_id, player_id) DO UPDATE SET
       legal_balls = EXCLUDED.legal_balls, runs_conceded = EXCLUDED.runs_conceded,
       wickets = EXCLUDED.wickets, wides = EXCLUDED.wides, no_balls = EXCLUDED.no_balls,
       dots = EXCLUDED.dots, maidens = EXCLUDED.maidens, fours = EXCLUDED.fours,
       sixes = EXCLUDED.sixes`,
    [
      inningsId,
      w.playerId,
      w.legalBalls,
      w.runsConceded,
      w.wickets,
      w.wides,
      w.noBalls,
      w.dots,
      w.maidens,
      w.fours,
      w.sixes,
    ],
  );
}

/** Window bookkeeping for one delivery (plan §10.2). */
async function updateWindows(
  c: pg.ClientBase,
  matchId: string,
  inningsId: string,
  r: DeliveryResult,
  seq: number,
): Promise<void> {
  const { ball } = r;
  if (ball.deliveryInOver === 1) {
    // First delivery of the over, legal or not: lock its window and open the next one.
    const locked = await c.query(
      `UPDATE overs SET status = 'locked', locked_at_seq = $4, innings_id = $5
        WHERE match_id = $1 AND innings_no = $2 AND over_index = $3 AND status = 'open'`,
      [matchId, ball.inningsNo, ball.overIndex, seq, inningsId],
    );
    if (locked.rowCount === 0) {
      await c.query(
        `INSERT INTO overs (id, match_id, innings_no, over_index, innings_id, status, locked_at_seq)
         VALUES ($1, $2, $3, $4, $5, 'locked', $6)
         ON CONFLICT (match_id, innings_no, over_index) DO NOTHING`,
        [uuidv7(), matchId, ball.inningsNo, ball.overIndex, inningsId, seq],
      );
    }
    if (ball.overIndex < 19) {
      await c.query(
        `INSERT INTO overs (id, match_id, innings_no, over_index, innings_id, status, opened_at_seq)
         VALUES ($1, $2, $3, $4, $5, 'open', $6)
         ON CONFLICT (match_id, innings_no, over_index) DO NOTHING`,
        [uuidv7(), matchId, ball.inningsNo, ball.overIndex + 1, inningsId, seq],
      );
    }
  }
  const over = await c.query<{ id: string; runs: number }>(
    `UPDATE overs SET runs = runs + $4, legal_balls = legal_balls + $5
      WHERE match_id = $1 AND innings_no = $2 AND over_index = $3
      RETURNING id, runs`,
    [matchId, ball.inningsNo, ball.overIndex, ball.totalRuns, ball.isLegal ? 1 : 0],
  );
  const row = over.rows[0];
  if (row === undefined) throw new Error(`window ${String(ball.overIndex)} missing`);
  if (r.overCompleted || r.inningsEnded) await settleWindow(c, row.id, matchId, row.runs, seq);
}

/**
 * Generates and persists exactly one delivery for the stream. Ticker calls must pass the
 * epoch they acquired; a stale epoch rolls back with FencingError.
 */
export async function commitDelivery(
  pool: pg.Pool,
  streamId: string,
  opts: CommitOptions,
): Promise<CommittedDelivery> {
  if (opts.source === 'ticker' && opts.epoch === undefined) {
    throw new Error('ticker deliveries need a fencing epoch');
  }
  let newCache: { inningsId: string; lastSeq: number; state: InningsState } | undefined;

  const result = await withTransaction(pool, async (c) => {
    // 1. Stream row (serialises every writer) + fencing.
    let stream = await lockStream(c, streamId);
    if (opts.source === 'ticker' && opts.epoch !== stream.simulator_epoch) {
      throw new FencingError(opts.epoch as number, stream.simulator_epoch);
    }
    if (stream.current_match_id === null) {
      await createCycle(c, stream, null);
      stream = await lockStream(c, streamId);
    }

    // 2. Match and live innings.
    const m = await c.query<MatchRow>(
      `SELECT id, cycle_no, seed, team_a_id, team_b_id, status FROM matches
        WHERE id = $1 FOR UPDATE`,
      [stream.current_match_id],
    );
    const match = m.rows[0];
    if (match?.status !== 'live') throw new Error(`stream ${streamId} has no live match`);
    const i = await c.query<InningsRow>(
      `SELECT id, innings_no, batting_team_id, bowling_team_id, target, runs, wickets,
              legal_balls, delivery_index, striker_id, non_striker_id, next_batting_order,
              free_hit_pending
         FROM innings WHERE match_id = $1 AND status = 'live'
        ORDER BY innings_no DESC LIMIT 1 FOR UPDATE`,
      [match.id],
    );
    const inn = i.rows[0];
    if (inn === undefined) throw new Error(`match ${match.id} has no live innings`);

    // 3. Generate the delivery from the stateless RNG.
    const live = await loadLiveState(c, stream, inn);
    if (opts.outcome === 'W' && live.freeHitPending) {
      throw new HttpError(409, 'OUTCOME_NOT_ALLOWED', 'Only a run out is possible on a free hit');
    }
    const teams = await loadTeams(c, [inn.batting_team_id, inn.bowling_team_id]);
    const battingTeam = infoOf(teams, inn.batting_team_id).team;
    const bowlingTeam = infoOf(teams, inn.bowling_team_id).team;
    const ready = ensureBowler(live, { seed: match.seed, battingTeam, bowlingTeam });
    const rng = rngFor(match.seed, ready.inningsNo, ready.deliveryIndex + 1, RNG_TAG.delivery);
    const outcome = generateOutcome(
      { state: ready, battingTeam, bowlingTeam },
      rng,
      opts.outcome === undefined ? undefined : FORCED[opts.outcome],
    );
    const r = applyDelivery(ready, outcome);
    const seq = stream.last_seq + 1;
    const b = r.ball;

    // 4. Immutable fact row.
    const ins = await c.query<{ id: number }>(
      `INSERT INTO balls (stream_id, seq, match_id, innings_id, innings_no, over_index, ball_in_over,
         delivery_in_over, batter_id, non_striker_id, bowler_id, runs_bat, extra_type, extra_runs,
         total_runs, is_legal, is_free_hit, is_wicket, wicket_kind, dismissed_id, fielder_id,
         bowler_credited, team_runs_after, team_wickets_after, team_legal_balls_after,
         batter_runs_after, batter_balls_after, bowler_runs_after, bowler_wickets_after,
         bowler_legal_balls_after, target, outcome_code, generated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,
               $24,$25,$26,$27,$28,$29,$30,$31,$32, clock_timestamp())
       RETURNING id`,
      [
        streamId,
        seq,
        match.id,
        inn.id,
        b.inningsNo,
        b.overIndex,
        b.ballInOver,
        b.deliveryInOver,
        b.batterId,
        b.nonStrikerId,
        b.bowlerId,
        b.runsBat,
        b.extraType,
        b.extraRuns,
        b.totalRuns,
        b.isLegal,
        b.isFreeHit,
        b.isWicket,
        b.wicketKind,
        b.dismissedId,
        b.fielderId,
        b.bowlerCredited,
        b.teamRunsAfter,
        b.teamWicketsAfter,
        b.teamLegalBallsAfter,
        b.batterRunsAfter,
        b.batterBallsAfter,
        b.bowlerRunsAfter,
        b.bowlerWicketsAfter,
        b.bowlerLegalBallsAfter,
        b.target,
        b.outcomeCode,
      ],
    );
    const ballId = (ins.rows[0] as { id: number }).id;

    // 5. Projections, then windows (lock order: innings → overs → predictions → leaderboard).
    await writeProjections(c, inn.id, r, seq);
    await updateWindows(c, match.id, inn.id, r, seq);
    await c.query(
      'UPDATE matches SET first_seq = COALESCE(first_seq, $2), last_seq = $2 WHERE id = $1',
      [match.id, seq],
    );

    // 6. Innings end → next innings, or match end → result + next cycle (same transaction).
    let matchEnded = false;
    let nextMatchId: string | null = null;
    if (r.inningsEnded) {
      await voidOpenWindows(c, match.id);
      if (r.state.inningsNo === 1) {
        await insertInnings(
          c,
          match.id,
          startInnings({
            inningsNo: 2,
            battingTeam: bowlingTeam,
            bowlingTeam: battingTeam,
            target: r.state.runs + 1,
          }),
          seq,
        );
      } else {
        const res = matchResult(r.state);
        const name = (id: string) => infoOf(teams, id).name;
        await c.query(
          `UPDATE matches SET status = 'completed', winner_team_id = $2, result_text = $3,
                  win_margin_runs = $4, win_margin_wickets = $5, completed_at = clock_timestamp()
            WHERE id = $1`,
          [
            match.id,
            res.winnerTeamId,
            resultText(res, name),
            res.kind === 'runs' ? res.margin : null,
            res.kind === 'wickets' ? res.margin : null,
          ],
        );
        matchEnded = true;
        nextMatchId = (await createCycle(c, stream, seq)).matchId;
      }
    }

    // 7. Outbox (commentary job survives crashes), NOTIFY (delivered on commit), last_seq.
    await c.query(
      `INSERT INTO outbox_events (type, dedupe_key, payload) VALUES ('commentary', $1, $2)
       ON CONFLICT (dedupe_key) DO NOTHING`,
      [`commentary:${streamId}:${String(seq)}`, { streamId, seq, ballId, matchId: match.id }],
    );
    await c.query('SELECT pg_notify($1, $2)', [
      BALL_NOTIFY_CHANNEL,
      JSON.stringify({ streamId, seq }),
    ]);
    await c.query('UPDATE match_streams SET last_seq = $2 WHERE id = $1', [streamId, seq]);

    newCache = r.inningsEnded ? undefined : { inningsId: inn.id, lastSeq: seq, state: r.state };
    return {
      streamId,
      seq,
      ballId,
      matchId: match.id,
      inningsId: inn.id,
      cycleNo: match.cycle_no,
      inningsEnded: r.inningsEnded,
      matchEnded,
      nextMatchId,
    };
  });

  if (newCache === undefined) liveCache.delete(streamId);
  else liveCache.set(streamId, newCache);
  return { ...result, committedAt: new Date() };
}
