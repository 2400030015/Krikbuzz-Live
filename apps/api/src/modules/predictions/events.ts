import type pg from 'pg';
import type { Bucket, NonBallEvent } from '@krikbuzz/shared';
import type { CommittedDelivery } from '../sim/commit.js';
import { eligibleWindow, topOfLeaderboard } from './service.js';

const TOP = 10;

interface TransitionRow {
  innings_no: 1 | 2;
  over_index: number;
  cycle_no: number;
  status: 'open' | 'locked' | 'settled' | 'void';
  runs: number;
  bucket: Bucket | null;
}

/**
 * The `prediction_window` and `leaderboard` frames for one committed delivery (plan §10.4).
 * Each transition is read back from the seq stored on the window, never from its current
 * status, so a publication that runs late still describes this ball.
 */
export async function predictionEvents(
  pool: pg.Pool,
  publicId: string,
  d: CommittedDelivery,
): Promise<NonBallEvent[]> {
  const t = await pool.query<TransitionRow>(
    `SELECT o.innings_no, o.over_index, m.cycle_no, t.status, o.runs, o.actual_bucket AS bucket
       FROM overs o JOIN matches m ON m.id = o.match_id
       CROSS JOIN LATERAL (VALUES
         (1, 'locked',  o.locked_at_seq = $3),
         (2, 'settled', o.settled_at_seq = $3),
         (3, 'void',    o.status = 'void' AND $4 AND o.innings_id = $5),
         (4, 'open',    o.opened_at_seq = $3 AND o.status <> 'void')) AS t(ord, status, hit)
      WHERE o.match_id IN ($1, $2) AND t.hit
      ORDER BY t.ord`,
    [d.matchId, d.nextMatchId, d.seq, d.inningsEnded, d.inningsId],
  );
  if (t.rows.length === 0) return [];
  const eligible = await eligibleWindow(pool, d.nextMatchId ?? d.matchId);
  const events: NonBallEvent[] = t.rows.map((w) => ({
    type: 'prediction_window',
    id: `pw:${String(w.cycle_no)}:${String(w.innings_no)}:${String(w.over_index)}:${w.status}`,
    matchId: publicId,
    cycle: w.cycle_no,
    innings: w.innings_no,
    over: w.over_index,
    status: w.status,
    runs: w.status === 'settled' ? w.runs : null,
    bucket: w.status === 'settled' ? w.bucket : null,
    atBallSeq: d.seq,
    windowVersion: d.seq,
    eligible,
  }));
  const settled = t.rows.find((w) => w.status === 'settled');
  if (settled !== undefined) {
    const top = await topOfLeaderboard(pool, d.matchId, TOP);
    events.push({
      type: 'leaderboard',
      id: `lb:${String(d.cycleNo)}:${String(settled.innings_no)}:${String(settled.over_index)}`,
      matchId: publicId,
      cycle: d.cycleNo,
      leaderboardVersion: d.seq,
      settled: { innings: settled.innings_no, over: settled.over_index },
      top: top.map(({ rank, userId, name, points }) => ({ rank, userId, name, points })),
    });
  }
  return events;
}
