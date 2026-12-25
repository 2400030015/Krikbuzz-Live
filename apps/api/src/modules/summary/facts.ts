import { formatOvers, MAX_LEGAL_BALLS } from '@krikbuzz/shared';
import type pg from 'pg';

/** One true sentence about an innings, with the balls that prove it. */
export interface Highlight {
  id: string;
  text: string;
  evidenceSeqs: number[];
  /** How much it matters when the rules choose. */
  weight: number;
}

export interface SummaryBall {
  seq: number;
  over: number;
  batterId: string;
  batter: string;
  nonStriker: string;
  bowlerId: string;
  bowler: string;
  bat: number;
  total: number;
  wicket: boolean;
  /** Totals right after this ball, as stored with it. */
  runs: number;
  wickets: number;
  legalBalls: number;
  batterRuns: number;
  batterBalls: number;
  bowlerRuns: number;
  bowlerWickets: number;
}
export interface SummaryInnings {
  short: string;
  innings: 1 | 2;
  target: number | null;
  balls: SummaryBall[];
}

const count = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`;
const seqs = (balls: SummaryBall[]) => balls.map((b) => b.seq);

function groups(balls: SummaryBall[], key: (b: SummaryBall) => string | number): SummaryBall[][] {
  const m = new Map<string | number, SummaryBall[]>();
  for (const b of balls) {
    const g = m.get(key(b));
    if (g === undefined) m.set(key(b), [b]);
    else g.push(b);
  }
  return [...m.values()];
}
const lastOf = (balls: SummaryBall[]): SummaryBall => {
  const b = balls.at(-1);
  if (b === undefined) throw new Error('an innings has at least one ball');
  return b;
};
const best = (all: SummaryBall[][], score: (g: SummaryBall[]) => number) =>
  [...all].sort((a, b) => score(b) - score(a));

/** The most wickets within 12 deliveries in a row. */
function collapse(balls: SummaryBall[]): SummaryBall[] {
  const out = balls.filter((b) => b.wicket);
  let found: SummaryBall[] = [];
  for (const [i, first] of out.entries()) {
    const run = out.slice(i).filter((b) => b.seq - first.seq < 12);
    if (run.length > found.length) found = run;
  }
  return found;
}

/** Every highlight this innings can support, most important first. Always three or more. */
export function highlightsOf({ short, innings, target, balls }: SummaryInnings): Highlight[] {
  const end = lastOf(balls);
  const list: Highlight[] = [];
  const add = (id: string, weight: number, text: string, evidence: SummaryBall[]) =>
    list.push({ id, weight, text, evidenceSeqs: seqs(evidence) });
  const total = `${String(end.runs)}/${String(end.wickets)}`;

  if (innings === 1 || target === null) {
    const to = `setting a target of ${String(end.runs + 1)}`;
    add('total', 40, `${short} made ${total} in ${formatOvers(end.legalBalls)} overs, ${to}.`, [
      end,
    ]);
  } else if (end.runs >= target) {
    const left = count(MAX_LEGAL_BALLS - end.legalBalls, 'ball');
    add('result', 100, `${short} chased down ${String(target)} with ${left} to spare.`, [end]);
  } else if (end.runs === target - 1) {
    add('result', 100, `${short} finished level on ${String(end.runs)}: a tie.`, [end]);
  } else {
    const by = count(target - 1 - end.runs, 'run');
    add('result', 100, `${short} finished on ${total} and lost by ${by}.`, [end]);
  }

  const batters = best(
    groups(balls, (b) => b.batterId),
    (g) => lastOf(g).batterRuns * 1000 - lastOf(g).batterBalls,
  );
  for (const [i, g] of batters.slice(0, 2).entries()) {
    const b = lastOf(g);
    if (i === 1 && b.batterRuns < 30) break;
    const off = `${String(b.batterRuns)} off ${count(b.batterBalls, 'ball')}`;
    const sixes = g.filter((x) => x.bat === 6).length;
    const extra = sixes > 0 ? `, with ${count(sixes, 'six', 'sixes')}` : '';
    if (i === 0) add('top_scorer', 90, `${b.batter} top-scored with ${off}${extra}.`, g);
    else add('second_scorer', 50, `${b.batter} backed it up with ${off}${extra}.`, g);
  }

  const bowler = best(
    groups(balls, (b) => b.bowlerId),
    (g) => lastOf(g).bowlerWickets * 1000 - lastOf(g).bowlerRuns,
  )[0];
  if (bowler !== undefined && lastOf(bowler).bowlerWickets >= 2) {
    const b = lastOf(bowler);
    const text = `${b.bowler} was the best bowler with ${String(b.bowlerWickets)}/${String(b.bowlerRuns)}.`;
    add('best_bowler', 80, text, bowler);
  }

  const overRuns = (g: SummaryBall[]) => g.reduce((n, b) => n + b.total, 0);
  const over = best(
    groups(balls, (b) => b.over),
    overRuns,
  )[0];
  if (over !== undefined) {
    const o = lastOf(over);
    const text = `Over ${String(o.over + 1)}, bowled by ${o.bowler}, was the biggest: ${count(overRuns(over), 'run')}.`;
    add('biggest_over', 60, text, over);
  }

  const fallen = collapse(balls);
  const firstOut = fallen[0];
  if (firstOut !== undefined && fallen.length >= 3) {
    const lastOut = lastOf(fallen);
    const n = lastOut.seq - firstOut.seq + 1;
    const text = `${count(fallen.length, 'wicket')} fell in ${count(n, 'ball')}, leaving ${short} ${String(lastOut.runs)}/${String(lastOut.wickets)}.`;
    add('collapse', 75, text, fallen);
  }

  // A partnership runs up to and including the ball that ended it.
  const stand = best(
    groups(balls, (b) => (b.wicket ? b.wickets - 1 : b.wickets)),
    overRuns,
  )[0];
  if (stand !== undefined && overRuns(stand) >= 30) {
    const b = lastOf(stand);
    const text = `${b.batter} and ${b.nonStriker} put on ${String(overRuns(stand))}, the best partnership.`;
    add('partnership', 55, text, stand);
  }

  const early = balls.filter((b) => b.over < 6);
  const six = lastOf(early);
  if (six.legalBalls === 36) {
    const text = `${short} were ${String(six.runs)}/${String(six.wickets)} after the six-over powerplay.`;
    add('powerplay', 35, text, [six]);
  }
  return list.sort((a, b) => b.weight - a.weight);
}

export async function loadSummaryInnings(
  pool: pg.Pool,
  inningsId: string,
): Promise<SummaryInnings> {
  const r = await pool.query<
    SummaryBall & { short: string; innings: 1 | 2; target: number | null }
  >(
    `SELECT b.seq, b.over_index AS over, b.batter_id AS "batterId", pb.short_name AS batter,
            pn.short_name AS "nonStriker", b.bowler_id AS "bowlerId", bo.short_name AS bowler,
            b.runs_bat AS bat, b.total_runs AS total, b.is_wicket AS wicket, b.team_runs_after AS runs,
            b.team_wickets_after AS wickets, b.team_legal_balls_after AS "legalBalls",
            b.batter_runs_after AS "batterRuns", b.batter_balls_after AS "batterBalls",
            b.bowler_runs_after AS "bowlerRuns", b.bowler_wickets_after AS "bowlerWickets",
            t.short_code AS short, b.innings_no AS innings, b.target
       FROM balls b JOIN innings i ON i.id = b.innings_id JOIN teams t ON t.id = i.batting_team_id
       JOIN players pb ON pb.id = b.batter_id JOIN players pn ON pn.id = b.non_striker_id
       JOIN players bo ON bo.id = b.bowler_id
      WHERE b.innings_id = $1 ORDER BY b.seq`,
    [inningsId],
  );
  const first = r.rows[0];
  if (first === undefined) throw new Error('innings has no balls');
  return { short: first.short, innings: first.innings, target: first.target, balls: r.rows };
}
