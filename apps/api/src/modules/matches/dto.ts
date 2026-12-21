import {
  currentRunRate,
  economy,
  formatOvers,
  requiredRunRate,
  ballsRemaining,
  strikeRate,
  type BallDTO,
  type Score,
} from '@krikbuzz/shared';
import type { BallRow } from '../sim/commit.js';

export function scoreOf(
  runs: number,
  wickets: number,
  legalBalls: number,
  target: number | null,
): Score {
  const rrr = requiredRunRate(target, runs, legalBalls);
  return {
    runs,
    wickets,
    overs: formatOvers(legalBalls),
    legalBalls,
    crr: Number(currentRunRate(runs, legalBalls)),
    target,
    required: target === null ? null : Math.max(target - runs, 0),
    ballsRemaining: ballsRemaining(legalBalls),
    rrr: rrr === null ? null : Number(rrr),
  };
}

export const rate = (v: string | null): number | null => (v === null ? null : Number(v));
export { strikeRate, economy };

/** A ball row joined with names, cycle and commentary (see BALL_DTO_SELECT). */
export interface BallDtoRow extends BallRow {
  recorded_at: Date;
  cycle_no: number;
  public_id: string;
  batting_short: string;
  batter_name: string;
  non_striker_name: string;
  bowler_name: string;
  dismissed_name: string | null;
  fielder_name: string | null;
  commentary_text: string | null;
  commentary_source: 'ai' | 'fallback' | null;
}

/** Every column BallDTO needs, from `balls b` and its joins (BALL_DTO_FROM). */
export const BALL_DTO_COLUMNS = `
         b.id, b.seq, b.innings_no, b.over_index, b.ball_in_over, b.delivery_in_over, b.batter_id,
         b.non_striker_id, b.bowler_id, b.runs_bat, b.extra_type, b.extra_runs, b.total_runs,
         b.is_legal, b.is_free_hit, b.is_wicket, b.wicket_kind, b.dismissed_id, b.fielder_id,
         b.bowler_credited, b.team_runs_after, b.team_wickets_after, b.team_legal_balls_after,
         b.batter_runs_after, b.batter_balls_after, b.bowler_runs_after, b.bowler_wickets_after,
         b.bowler_legal_balls_after, b.target, b.outcome_code, b.recorded_at,
         m.cycle_no, s.public_id, t.short_code AS batting_short,
         pb.short_name AS batter_name, pn.short_name AS non_striker_name,
         pw.short_name AS bowler_name, pd.short_name AS dismissed_name, pf.short_name AS fielder_name,
         ac.text AS commentary_text, ac.source AS commentary_source`;

export const BALL_DTO_FROM = `
    FROM balls b
    JOIN matches m ON m.id = b.match_id
    JOIN match_streams s ON s.id = b.stream_id
    JOIN innings i ON i.id = b.innings_id
    JOIN teams t ON t.id = i.batting_team_id
    JOIN players pb ON pb.id = b.batter_id
    JOIN players pn ON pn.id = b.non_striker_id
    JOIN players pw ON pw.id = b.bowler_id
    LEFT JOIN players pd ON pd.id = b.dismissed_id
    LEFT JOIN players pf ON pf.id = b.fielder_id
    LEFT JOIN ai_commentary ac ON ac.ball_id = b.id`;

export const BALL_DTO_SELECT = `SELECT ${BALL_DTO_COLUMNS} ${BALL_DTO_FROM}`;

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

function runWords(n: number): string {
  return n === 0 ? 'no run' : n === 4 ? 'four' : n === 6 ? 'six' : plural(n, 'run');
}

/** Factual one-line description built only from stored facts (no shot, line or length). */
export function describeBall(r: BallDtoRow): string {
  let what: string;
  if (r.is_wicket) {
    const out = r.dismissed_name ?? 'batter';
    const by = r.fielder_name === null ? '' : ` by ${r.fielder_name}`;
    const how =
      r.wicket_kind === 'run_out'
        ? `run out${by}`
        : r.wicket_kind === 'caught'
          ? `caught${by}`
          : r.wicket_kind === 'stumped'
            ? `stumped${by}`
            : String(r.wicket_kind);
    what = `${r.extra_type === 'wide' ? 'wide, ' : ''}OUT! ${out} ${how}`;
  } else {
    switch (r.extra_type) {
      case 'none':
        what = runWords(r.runs_bat);
        break;
      case 'wide':
        what = r.extra_runs === 1 ? 'wide' : `wide, ${plural(r.extra_runs - 1, 'run')} taken`;
        break;
      case 'no_ball':
        what = r.runs_bat === 0 ? 'no-ball' : `no-ball, ${runWords(r.runs_bat)}`;
        break;
      case 'bye':
        what = plural(r.extra_runs, 'bye');
        break;
      case 'leg_bye':
        what = plural(r.extra_runs, 'leg-bye');
        break;
    }
  }
  const fh = r.is_free_hit ? ' (free hit)' : '';
  return `${r.bowler_name} to ${r.batter_name}${fh}, ${what}. ${r.batting_short} ${String(r.team_runs_after)}/${String(r.team_wickets_after)}.`;
}

export function toBallDTO(r: BallDtoRow): BallDTO {
  return {
    seq: r.seq,
    matchId: r.public_id,
    cycle: r.cycle_no,
    innings: r.innings_no,
    over: r.over_index,
    overNumber: r.over_index + 1,
    ball: r.ball_in_over,
    deliveryInOver: r.delivery_in_over,
    label: `${String(r.over_index)}.${String(r.ball_in_over)}`,
    batter: { id: r.batter_id, name: r.batter_name },
    nonStriker: { id: r.non_striker_id, name: r.non_striker_name },
    bowler: { id: r.bowler_id, name: r.bowler_name },
    runs: { bat: r.runs_bat, extras: r.extra_runs, total: r.total_runs },
    extra: r.extra_type === 'none' ? null : { type: r.extra_type, runs: r.extra_runs },
    legal: r.is_legal,
    freeHit: r.is_free_hit,
    wicket:
      r.wicket_kind === null || r.dismissed_id === null
        ? null
        : {
            kind: r.wicket_kind,
            playerOut: { id: r.dismissed_id, name: r.dismissed_name ?? '' },
            ...(r.fielder_id === null
              ? {}
              : { fielder: { id: r.fielder_id, name: r.fielder_name ?? '' } }),
            bowlerCredited: r.bowler_credited,
          },
    boundary: r.runs_bat === 4 ? 'four' : r.runs_bat === 6 ? 'six' : null,
    outcome: r.outcome_code,
    score: scoreOf(r.team_runs_after, r.team_wickets_after, r.team_legal_balls_after, r.target),
    batterAfter: { runs: r.batter_runs_after, balls: r.batter_balls_after },
    bowlerAfter: {
      overs: formatOvers(r.bowler_legal_balls_after),
      runs: r.bowler_runs_after,
      wickets: r.bowler_wickets_after,
    },
    description: describeBall(r),
    recordedAt: r.recorded_at.toISOString(),
    commentary:
      r.commentary_text === null || r.commentary_source === null
        ? null
        : { text: r.commentary_text, source: r.commentary_source },
  };
}
