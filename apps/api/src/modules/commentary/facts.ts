import { MAX_LEGAL_BALLS, MAX_WICKETS, type BallDTO } from '@krikbuzz/shared';
import type pg from 'pg';
import { BALL_DTO_COLUMNS, BALL_DTO_FROM, toBallDTO, type BallDtoRow } from '../matches/dto.js';

export type CommentaryEvent =
  | 'dot'
  | 'single'
  | 'two'
  | 'three'
  | 'four'
  | 'six'
  | 'wide'
  | 'no_ball'
  | 'bye'
  | 'leg_bye'
  | 'bowled'
  | 'caught'
  | 'lbw'
  | 'run_out'
  | 'stumped';

/** Everything a line may mention, all from stored columns of this delivery (plan §12.3). */
export interface CommentaryFacts {
  seq: number;
  event: CommentaryEvent;
  innings: 1 | 2;
  battingShort: string;
  batter: string;
  bowler: string;
  playerOut: string | null;
  fielder: string | null;
  /** All runs from this ball, and those off the bat. */
  total: number;
  bat: number;
  freeHit: boolean;
  score: { runs: number; wickets: number };
  batterRuns: number;
  batterBalls: number;
  bowlerWickets: number;
  bowlerRuns: number;
  /** 50 or 100 when the batter reached it on this ball. */
  milestone: 50 | 100 | null;
  /** Number and total runs of the over this ball completed. */
  overDone: { number: number; runs: number } | null;
  target: number | null;
  required: number | null;
  ballsLeft: number;
  /** Wickets in this innings over the last 12 deliveries, this one included. */
  recentWickets: number;
  end: 'chase_won' | 'all_out' | 'overs' | null;
}

const RUNS: Partial<Record<number, CommentaryEvent>> = {
  0: 'dot',
  1: 'single',
  2: 'two',
  3: 'three',
  4: 'four',
  6: 'six',
};

function eventOf(b: BallDTO): CommentaryEvent {
  if (b.wicket !== null) return b.wicket.kind;
  if (b.extra !== null) return b.extra.type;
  const event = RUNS[b.runs.bat];
  if (event === undefined) throw new Error(`no event for ${String(b.runs.bat)} runs`);
  return event;
}

export function factsOf(
  b: BallDTO,
  battingShort: string,
  overRuns: number,
  recentWickets: number,
): CommentaryFacts {
  const before = b.batterAfter.runs - b.runs.bat;
  const crossed = (n: number) => before < n && b.batterAfter.runs >= n;
  const { score } = b;
  return {
    seq: b.seq,
    event: eventOf(b),
    innings: b.innings,
    battingShort,
    batter: b.batter.name,
    bowler: b.bowler.name,
    playerOut: b.wicket?.playerOut.name ?? null,
    fielder: b.wicket?.fielder?.name ?? null,
    total: b.runs.total,
    bat: b.runs.bat,
    freeHit: b.freeHit,
    score: { runs: score.runs, wickets: score.wickets },
    batterRuns: b.batterAfter.runs,
    batterBalls: b.batterAfter.balls,
    bowlerWickets: b.bowlerAfter.wickets,
    bowlerRuns: b.bowlerAfter.runs,
    milestone: crossed(100) ? 100 : crossed(50) ? 50 : null,
    overDone:
      b.legal && score.legalBalls % 6 === 0 ? { number: b.overNumber, runs: overRuns } : null,
    target: score.target,
    required: score.required,
    ballsLeft: score.ballsRemaining,
    recentWickets,
    end:
      score.required === 0
        ? 'chase_won'
        : score.wickets >= MAX_WICKETS
          ? 'all_out'
          : score.legalBalls >= MAX_LEGAL_BALLS
            ? 'overs'
            : null,
  };
}

interface FactsRow extends BallDtoRow {
  id: number;
  stream_id: string;
  over_runs: number;
  recent_wickets: number;
}

export interface BallFactsSource {
  ballId: number;
  streamId: string;
  matchId: string;
  facts: CommentaryFacts;
}

/** Facts for many balls at once, keyed by ball id. seq has no gaps, so ranges are exact. */
export async function loadFacts(
  db: pg.Pool | pg.ClientBase,
  ballIds: number[],
): Promise<Map<number, BallFactsSource>> {
  const r = await db.query<FactsRow>(
    `SELECT ${BALL_DTO_COLUMNS}, b.stream_id,
            (SELECT COALESCE(sum(o.total_runs), 0)::int FROM balls o
              WHERE o.stream_id = b.stream_id
                AND o.seq > b.seq - b.delivery_in_over AND o.seq <= b.seq) AS over_runs,
            (SELECT count(*)::int FROM balls w
              WHERE w.stream_id = b.stream_id AND w.innings_id = b.innings_id
                AND w.seq > b.seq - 12 AND w.seq <= b.seq AND w.is_wicket) AS recent_wickets
     ${BALL_DTO_FROM}
     WHERE b.id = ANY($1::bigint[])`,
    [ballIds],
  );
  return new Map(
    r.rows.map((row) => {
      const dto = toBallDTO(row);
      const facts = factsOf(dto, row.batting_short, row.over_runs, row.recent_wickets);
      return [row.id, { ballId: row.id, streamId: row.stream_id, matchId: row.public_id, facts }];
    }),
  );
}
