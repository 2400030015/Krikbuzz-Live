import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { BALL_COLUMNS, factsFromRow, type BallRow } from '../../src/modules/sim/commit.js';
import { rebuildInnings, type InningsState } from '@krikbuzz/shared';
import { loadTeams, infoOf } from '../../src/modules/sim/teams.js';

/** A fresh stream with no match yet (the simulator creates cycle 1). */
export async function createStream(pool: pg.Pool): Promise<{ streamId: string; publicId: string }> {
  const streamId = randomUUID();
  const publicId = `s-${streamId.slice(0, 8)}`;
  await pool.query(
    'INSERT INTO match_streams (id, public_id, stream_instance_id) VALUES ($1, $2, $3)',
    [streamId, publicId, randomUUID()],
  );
  await pool.query('INSERT INTO chat_streams (stream_id) VALUES ($1)', [streamId]);
  return { streamId, publicId };
}

export async function streamSeqs(pool: pg.Pool, streamId: string): Promise<number[]> {
  const r = await pool.query<{ seq: number }>(
    'SELECT seq FROM balls WHERE stream_id = $1 ORDER BY seq',
    [streamId],
  );
  return r.rows.map((x) => x.seq);
}

export const isContiguous = (seqs: number[]): boolean => seqs.every((s, i) => s === i + 1);

/** Rebuilds an innings from its stored balls with the engine. */
export async function rebuildFromDb(pool: pg.Pool, inningsId: string): Promise<InningsState> {
  const i = await pool.query<{
    innings_no: 1 | 2;
    batting_team_id: string;
    bowling_team_id: string;
    target: number | null;
  }>('SELECT innings_no, batting_team_id, bowling_team_id, target FROM innings WHERE id = $1', [
    inningsId,
  ]);
  const inn = i.rows[0];
  if (inn === undefined) throw new Error('innings not found');
  const client = await pool.connect();
  try {
    const teams = await loadTeams(client, [inn.batting_team_id, inn.bowling_team_id]);
    const balls = await client.query<BallRow>(
      `SELECT ${BALL_COLUMNS} FROM balls WHERE innings_id = $1 ORDER BY seq`,
      [inningsId],
    );
    return rebuildInnings(
      {
        inningsNo: inn.innings_no,
        battingTeam: infoOf(teams, inn.batting_team_id).team,
        bowlingTeam: infoOf(teams, inn.bowling_team_id).team,
        target: inn.target,
      },
      balls.rows.map((r, k) => factsFromRow(r, k + 1)),
    );
  } finally {
    client.release();
  }
}

/** Asserts every projection column for an innings equals the engine rebuild. Returns mismatches. */
export async function projectionMismatches(pool: pg.Pool, inningsId: string): Promise<string[]> {
  const s = await rebuildFromDb(pool, inningsId);
  const out: string[] = [];
  const inn = (
    await pool.query<Record<string, unknown>>(
      `SELECT runs, wickets, legal_balls, delivery_index, striker_id, non_striker_id,
              previous_over_bowler_id, next_batting_order, free_hit_pending, partnership_runs,
              partnership_balls, wides, no_balls, byes, leg_byes, status, end_reason
         FROM innings WHERE id = $1`,
      [inningsId],
    )
  ).rows[0] as Record<string, unknown>;
  const expected: Record<string, unknown> = {
    runs: s.runs,
    wickets: s.wickets,
    legal_balls: s.legalBalls,
    delivery_index: s.deliveryIndex,
    striker_id: s.strikerId,
    non_striker_id: s.nonStrikerId,
    previous_over_bowler_id: s.previousOverBowlerId,
    next_batting_order: s.nextBattingOrder,
    free_hit_pending: s.freeHitPending,
    partnership_runs: s.partnershipRuns,
    partnership_balls: s.partnershipBalls,
    wides: s.wides,
    no_balls: s.noBalls,
    byes: s.byes,
    leg_byes: s.legByes,
    status: s.status,
    end_reason: s.endReason,
  };
  for (const [k, v] of Object.entries(expected))
    if (inn[k] !== v) out.push(`innings.${k}: ${String(inn[k])} != ${String(v)}`);

  const bat = await pool.query<Record<string, unknown> & { player_id: string }>(
    `SELECT player_id, batting_position, runs, balls, fours, sixes, dots, is_out, dismissal_kind,
            dismissed_by_bowler_id FROM batting_stats WHERE innings_id = $1`,
    [inningsId],
  );
  if (bat.rows.length !== Object.keys(s.batting).length)
    out.push(`batting rows ${String(bat.rows.length)}`);
  for (const row of bat.rows) {
    const b = s.batting[row.player_id];
    if (b === undefined) {
      out.push(`unexpected batter ${row.player_id}`);
      continue;
    }
    const exp = {
      batting_position: b.position,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      dots: b.dots,
      is_out: b.isOut,
      dismissal_kind: b.dismissalKind,
      dismissed_by_bowler_id: b.dismissedByBowlerId,
    };
    for (const [k, v] of Object.entries(exp))
      if (row[k] !== v) out.push(`batting ${row.player_id}.${k}`);
  }
  const bowl = await pool.query<Record<string, unknown> & { player_id: string }>(
    `SELECT player_id, legal_balls, runs_conceded, wickets, wides, no_balls, dots, maidens, fours, sixes
       FROM bowling_stats WHERE innings_id = $1`,
    [inningsId],
  );
  if (bowl.rows.length !== Object.keys(s.bowling).length)
    out.push(`bowling rows ${String(bowl.rows.length)}`);
  for (const row of bowl.rows) {
    const b = s.bowling[row.player_id];
    if (b === undefined) {
      out.push(`unexpected bowler ${row.player_id}`);
      continue;
    }
    const exp = {
      legal_balls: b.legalBalls,
      runs_conceded: b.runsConceded,
      wickets: b.wickets,
      wides: b.wides,
      no_balls: b.noBalls,
      dots: b.dots,
      maidens: b.maidens,
      fours: b.fours,
      sixes: b.sixes,
    };
    for (const [k, v] of Object.entries(exp))
      if (row[k] !== v) out.push(`bowling ${row.player_id}.${k}`);
  }
  return out;
}
