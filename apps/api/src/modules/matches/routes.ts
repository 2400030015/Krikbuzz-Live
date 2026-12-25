import { latestSummary } from '../summary/service.js';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import {
  BallsQuerySchema,
  SimulateBodySchema,
  formatOvers,
  type MatchSummary,
  type Score,
} from '@krikbuzz/shared';
import { withTransaction } from '../../db/tx.js';
import { HttpError, validationError } from '../../lib/errors.js';
import { eligibleWindow } from '../predictions/service.js';
import { commitDelivery, type CommittedDelivery } from '../sim/commit.js';
import {
  BALL_DTO_SELECT,
  economy,
  rate,
  scoreOf,
  strikeRate,
  toBallDTO,
  type BallDtoRow,
} from './dto.js';

const PAGE = 1000;
const SNAPSHOT = { isolation: 'repeatable read', readOnly: true } as const;

interface StreamRef {
  id: string;
  public_id: string;
  last_seq: number;
  current_match_id: string | null;
  stream_instance_id: string;
}

const notFound = (id: string) => new HttpError(404, 'MATCH_NOT_FOUND', `Match ${id} not found`);

export async function streamByPublicId(
  c: pg.Pool | pg.ClientBase,
  publicId: string,
): Promise<StreamRef> {
  const r = await c.query<StreamRef>(
    `SELECT id, public_id, last_seq, current_match_id, stream_instance_id
       FROM match_streams WHERE public_id = $1`,
    [publicId],
  );
  const s = r.rows[0];
  if (s === undefined) throw notFound(publicId);
  return s;
}

function parseCycle(q: unknown): number | undefined {
  const v = (q as { cycle?: unknown }).cycle;
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !/^\d{1,9}$/.test(v) || Number(v) < 1) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'cycle must be a positive integer');
  }
  return Number(v);
}

interface MatchRow {
  id: string;
  cycle_no: number;
  status: 'live' | 'completed';
  result_text: string | null;
  winner_team_id: string | null;
  last_seq: number | null;
  toss_winner_id: string;
  batting_first_id: string;
}

export async function matchFor(
  c: pg.ClientBase,
  s: StreamRef,
  cycle: number | undefined,
): Promise<MatchRow> {
  const r =
    cycle === undefined
      ? await c.query<MatchRow>(
          `SELECT id, cycle_no, status, result_text, winner_team_id, last_seq, toss_winner_id, batting_first_id
             FROM matches WHERE id = $1`,
          [s.current_match_id],
        )
      : await c.query<MatchRow>(
          `SELECT id, cycle_no, status, result_text, winner_team_id, last_seq, toss_winner_id, batting_first_id
             FROM matches WHERE stream_id = $1 AND cycle_no = $2`,
          [s.id, cycle],
        );
  const m = r.rows[0];
  if (m === undefined)
    throw notFound(cycle === undefined ? s.public_id : `${s.public_id} cycle ${String(cycle)}`);
  return m;
}

export interface InningsView {
  id: string;
  innings_no: 1 | 2;
  status: 'live' | 'completed';
  end_reason: string | null;
  target: number | null;
  runs: number;
  wickets: number;
  legal_balls: number;
  striker_id: string | null;
  non_striker_id: string | null;
  current_bowler_id: string | null;
  previous_over_bowler_id: string | null;
  partnership_runs: number;
  partnership_balls: number;
  wides: number;
  no_balls: number;
  byes: number;
  leg_byes: number;
  bat_id: string;
  bat_name: string;
  bat_short: string;
  bowl_id: string;
  bowl_name: string;
  bowl_short: string;
}

export async function inningsOf(c: pg.ClientBase, matchId: string): Promise<InningsView[]> {
  const r = await c.query<InningsView>(
    `SELECT i.id, i.innings_no, i.status, i.end_reason, i.target, i.runs, i.wickets, i.legal_balls,
            i.striker_id, i.non_striker_id, i.current_bowler_id, i.previous_over_bowler_id,
            i.partnership_runs, i.partnership_balls, i.wides, i.no_balls, i.byes, i.leg_byes,
            bt.id AS bat_id, bt.name AS bat_name, bt.short_code AS bat_short,
            wt.id AS bowl_id, wt.name AS bowl_name, wt.short_code AS bowl_short
       FROM innings i JOIN teams bt ON bt.id = i.batting_team_id JOIN teams wt ON wt.id = i.bowling_team_id
      WHERE i.match_id = $1 ORDER BY i.innings_no`,
    [matchId],
  );
  return r.rows;
}

export const currentInnings = (all: InningsView[]): InningsView => {
  const cur = all.find((i) => i.status === 'live') ?? all.at(-1);
  if (cur === undefined) throw new Error('match has no innings');
  return cur;
};

export const scoreOfInnings = (i: InningsView): Score =>
  scoreOf(i.runs, i.wickets, i.legal_balls, i.target);

function summaryOf(s: StreamRef, m: MatchRow, cur: InningsView, lastSeq: number): MatchSummary {
  return {
    id: s.public_id,
    status: m.status,
    cycle: m.cycle_no,
    format: 'T20',
    teams: {
      batting: { id: cur.bat_id, name: cur.bat_name, short: cur.bat_short },
      bowling: { id: cur.bowl_id, name: cur.bowl_name, short: cur.bowl_short },
    },
    innings: cur.innings_no,
    score: scoreOfInnings(cur),
    lastSeq,
  };
}

interface BatRow {
  player_id: string;
  name: string;
  batting_position: number;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  dots: number;
  is_out: boolean;
  dismissal_kind: string | null;
  bowler_name: string | null;
}
interface BowlRow {
  player_id: string;
  name: string;
  legal_balls: number;
  runs_conceded: number;
  wickets: number;
  maidens: number;
  wides: number;
  no_balls: number;
  dots: number;
}

async function battingRows(c: pg.ClientBase, inningsId: string): Promise<BatRow[]> {
  return (
    await c.query<BatRow>(
      `SELECT bs.player_id, p.short_name AS name, bs.batting_position, bs.runs, bs.balls, bs.fours,
              bs.sixes, bs.dots, bs.is_out, bs.dismissal_kind, bw.short_name AS bowler_name
         FROM batting_stats bs JOIN players p ON p.id = bs.player_id
         LEFT JOIN players bw ON bw.id = bs.dismissed_by_bowler_id
        WHERE bs.innings_id = $1 ORDER BY bs.batting_position`,
      [inningsId],
    )
  ).rows;
}

async function bowlingRows(c: pg.ClientBase, inningsId: string): Promise<BowlRow[]> {
  return (
    await c.query<BowlRow>(
      `SELECT bs.player_id, p.short_name AS name, bs.legal_balls, bs.runs_conceded, bs.wickets,
              bs.maidens, bs.wides, bs.no_balls, bs.dots
         FROM bowling_stats bs JOIN players p ON p.id = bs.player_id
        WHERE bs.innings_id = $1 ORDER BY p.batting_order`,
      [inningsId],
    )
  ).rows;
}

const batterView = (b: BatRow) => ({
  id: b.player_id,
  name: b.name,
  position: b.batting_position,
  runs: b.runs,
  balls: b.balls,
  fours: b.fours,
  sixes: b.sixes,
  strikeRate: rate(strikeRate(b.runs, b.balls)),
  out: b.is_out,
  dismissal: b.is_out ? { kind: b.dismissal_kind, bowler: b.bowler_name } : null,
});

const bowlerView = (b: BowlRow) => ({
  id: b.player_id,
  name: b.name,
  overs: formatOvers(b.legal_balls),
  legalBalls: b.legal_balls,
  maidens: b.maidens,
  runs: b.runs_conceded,
  wickets: b.wickets,
  economy: rate(economy(b.runs_conceded, b.legal_balls)),
  wides: b.wides,
  noBalls: b.no_balls,
});

export function registerMatchRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  publish: (d: CommittedDelivery) => Promise<void> = () => Promise.resolve(),
): void {
  /** §8.5 — one REPEATABLE READ snapshot for the whole list. */
  app.get('/api/matches', async () =>
    withTransaction(
      pool,
      async (c) => {
        const streams = await c.query<StreamRef>(
          `SELECT id, public_id, last_seq, current_match_id, stream_instance_id FROM match_streams
            WHERE current_match_id IS NOT NULL
            ORDER BY (public_id = 'demo') DESC, created_at LIMIT 50`,
        );
        const matches: MatchSummary[] = [];
        for (const s of streams.rows) {
          const m = await matchFor(c, s, undefined);
          matches.push(summaryOf(s, m, currentInnings(await inningsOf(c, m.id)), s.last_seq));
        }
        return { matches };
      },
      SNAPSHOT,
    ),
  );

  /** §8.12 snapshot: score, batters, bowler, this over, partnership — all at `asOfSeq`. */
  app.get<{ Params: { id: string } }>('/api/matches/:id', async (request) => {
    const cycle = parseCycle(request.query);
    return withTransaction(
      pool,
      async (c) => {
        const s = await streamByPublicId(c, request.params.id);
        const m = await matchFor(c, s, cycle);
        const all = await inningsOf(c, m.id);
        const cur = currentInnings(all);
        const bat = await battingRows(c, cur.id);
        const bowl = await bowlingRows(c, cur.id);
        const bowlerId = cur.current_bowler_id ?? cur.previous_over_bowler_id;
        const overIndex = Math.floor(cur.legal_balls / 6);
        const thisOver = await c.query<{ seq: number; outcome_code: string }>(
          `SELECT seq, outcome_code FROM balls WHERE innings_id = $1 AND over_index = $2 ORDER BY seq`,
          [cur.id, overIndex],
        );
        const asOfSeq = cycle === undefined ? s.last_seq : (m.last_seq ?? 0);
        return {
          ...summaryOf(s, m, cur, s.last_seq),
          asOfSeq,
          streamInstanceId: s.stream_instance_id,
          result: m.result_text,
          tossWinnerId: m.toss_winner_id,
          battingFirstId: m.batting_first_id,
          inningsList: all.map((i) => ({
            innings: i.innings_no,
            team: { id: i.bat_id, name: i.bat_name, short: i.bat_short },
            status: i.status,
            endReason: i.end_reason,
            score: scoreOfInnings(i),
          })),
          batters: [cur.striker_id, cur.non_striker_id]
            .map((id) => bat.find((b) => b.player_id === id))
            .filter((b): b is BatRow => b !== undefined)
            .map((b) => ({ ...batterView(b), onStrike: b.player_id === cur.striker_id })),
          bowler: (() => {
            const b = bowl.find((x) => x.player_id === bowlerId);
            return b === undefined ? null : bowlerView(b);
          })(),
          thisOver: {
            over: overIndex,
            balls: thisOver.rows.map((r) => ({ seq: r.seq, outcome: r.outcome_code })),
          },
          partnership: { runs: cur.partnership_runs, balls: cur.partnership_balls },
          eligible: await eligibleWindow(c, m.id),
        };
      },
      SNAPSHOT,
    );
  });

  /** §8.12 full scorecard, both innings. */
  app.get<{ Params: { id: string } }>('/api/matches/:id/scorecard', async (request) => {
    const cycle = parseCycle(request.query);
    return withTransaction(
      pool,
      async (c) => {
        const s = await streamByPublicId(c, request.params.id);
        const m = await matchFor(c, s, cycle);
        const innings = [];
        for (const i of await inningsOf(c, m.id)) {
          innings.push({
            innings: i.innings_no,
            battingTeam: { id: i.bat_id, name: i.bat_name, short: i.bat_short },
            bowlingTeam: { id: i.bowl_id, name: i.bowl_name, short: i.bowl_short },
            status: i.status,
            endReason: i.end_reason,
            score: scoreOfInnings(i),
            extras: {
              wides: i.wides,
              noBalls: i.no_balls,
              byes: i.byes,
              legByes: i.leg_byes,
              total: i.wides + i.no_balls + i.byes + i.leg_byes,
            },
            batting: (await battingRows(c, i.id)).map(batterView),
            bowling: (await bowlingRows(c, i.id)).map(bowlerView),
          });
        }
        return {
          id: s.public_id,
          cycle: m.cycle_no,
          status: m.status,
          result: m.result_text,
          innings,
        };
      },
      SNAPSHOT,
    );
  });

  /** G2: the last finished innings in three facts, also from the match before. */
  app.get<{ Params: { id: string } }>('/api/matches/:id/summary', async (request) => {
    const stream = await streamByPublicId(pool, request.params.id);
    return latestSummary(pool, stream.id);
  });

  /**
   * §8.6 — every ball with seq > since, ascending, no default cap. Pages by seq up to the
   * last_seq read at the start (all of which are committed, because seqs are allocated and
   * committed under the stream lock), streaming the JSON array.
   */
  app.get<{ Params: { id: string } }>('/api/matches/:id/balls', async (request, reply) => {
    const q = BallsQuerySchema.safeParse(request.query);
    if (!q.success) throw validationError(q.error);
    const { since, limit, cycle } = q.data;
    const s = await streamByPublicId(pool, request.params.id);
    const upper = s.last_seq;
    let matchFilter: string | null = null;
    if (cycle !== undefined) {
      const m = await pool.query<{ id: string }>(
        'SELECT id FROM matches WHERE stream_id = $1 AND cycle_no = $2',
        [s.id, cycle],
      );
      matchFilter = m.rows[0]?.id ?? '00000000-0000-0000-0000-000000000000';
    }
    const page = (after: number, n: number) =>
      pool.query<BallDtoRow>(
        `${BALL_DTO_SELECT}
          WHERE b.stream_id = $1 AND b.seq > $2 AND b.seq <= $3 AND ($5::uuid IS NULL OR b.match_id = $5)
          ORDER BY b.seq LIMIT $4`,
        [s.id, after, upper, n, matchFilter],
      );

    if (limit !== undefined) {
      const rows = (await page(since, limit + 1)).rows;
      const balls = rows.slice(0, limit).map(toBallDTO);
      const hasMore = rows.length > limit;
      return { balls, hasMore, nextSince: balls.at(-1)?.seq ?? since };
    }

    async function* body(): AsyncGenerator<string> {
      yield '{"balls":[';
      let after = since;
      let first = true;
      for (;;) {
        const rows = (await page(after, PAGE)).rows;
        for (const r of rows) {
          yield (first ? '' : ',') + JSON.stringify(toBallDTO(r));
          first = false;
          after = r.seq;
        }
        if (rows.length < PAGE) break;
      }
      yield ']}';
    }
    return reply.type('application/json; charset=utf-8').send(Readable.from(body()));
  });

  /** §8.11 — admin only; commits through the same pipeline as the ticker. */
  app.post<{ Params: { id: string } }>(
    '/api/matches/:id/simulate',
    { preHandler: app.requireAdmin },
    async (request: FastifyRequest<{ Params: { id: string } }>) => {
      const parsed = SimulateBodySchema.safeParse(request.body ?? undefined);
      if (!parsed.success) throw validationError(parsed.error);
      const { count, outcome } = parsed.data;
      const s = await streamByPublicId(pool, request.params.id);
      const seqs: number[] = [];
      for (let k = 0; k < count; k++) {
        const d = await commitDelivery(pool, s.id, {
          source: 'admin',
          ...(k === 0 && outcome !== undefined ? { outcome } : {}),
        });
        seqs.push(d.seq);
        await publish(d);
      }
      await pool.query(
        `INSERT INTO admin_audit_log (actor_user_id, action, target, details) VALUES ($1, 'simulate', $2, $3)`,
        [request.user?.id ?? null, s.public_id, { count, outcome: outcome ?? null, seqs }],
      );
      const rows = await pool.query<BallDtoRow>(
        `${BALL_DTO_SELECT} WHERE b.stream_id = $1 AND b.seq = ANY($2::bigint[]) ORDER BY b.seq`,
        [s.id, seqs],
      );
      const score = await withTransaction(
        pool,
        async (c) => {
          const fresh = await streamByPublicId(c, request.params.id);
          const m = await matchFor(c, fresh, undefined);
          return scoreOfInnings(currentInnings(await inningsOf(c, m.id)));
        },
        SNAPSHOT,
      );
      return { balls: rows.rows.map(toBallDTO), score };
    },
  );
}
