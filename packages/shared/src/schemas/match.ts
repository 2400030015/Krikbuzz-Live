import { z } from 'zod';
import { EligibleWindowSchema } from './prediction.js';

/** Score block shared by GET /api/matches, snapshots and BallDTO (plan §8.5, §8.6). */
export const ScoreSchema = z.object({
  runs: z.number().int(),
  wickets: z.number().int(),
  overs: z.string(),
  legalBalls: z.number().int(),
  crr: z.number(),
  target: z.number().int().nullable(),
  required: z.number().int().nullable(),
  ballsRemaining: z.number().int(),
  rrr: z.number().nullable(),
});
export type Score = z.infer<typeof ScoreSchema>;

const PlayerRefSchema = z.object({ id: z.string(), name: z.string() });
const TeamRefSchema = z.object({ id: z.string(), name: z.string(), short: z.string() });

export const BallDTOSchema = z.object({
  seq: z.number().int().positive(),
  matchId: z.string(),
  cycle: z.number().int().positive(),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int(),
  overNumber: z.number().int(),
  ball: z.number().int(),
  deliveryInOver: z.number().int(),
  label: z.string(),
  batter: PlayerRefSchema,
  nonStriker: PlayerRefSchema,
  bowler: PlayerRefSchema,
  runs: z.object({ bat: z.number().int(), extras: z.number().int(), total: z.number().int() }),
  extra: z
    .object({ type: z.enum(['wide', 'no_ball', 'bye', 'leg_bye']), runs: z.number().int() })
    .nullable(),
  legal: z.boolean(),
  freeHit: z.boolean(),
  wicket: z
    .object({
      kind: z.enum(['bowled', 'caught', 'lbw', 'run_out', 'stumped']),
      playerOut: PlayerRefSchema,
      fielder: PlayerRefSchema.optional(),
      bowlerCredited: z.boolean(),
    })
    .nullable(),
  boundary: z.enum(['four', 'six']).nullable(),
  outcome: z.string(),
  score: ScoreSchema,
  batterAfter: z.object({ runs: z.number().int(), balls: z.number().int() }),
  bowlerAfter: z.object({ overs: z.string(), runs: z.number().int(), wickets: z.number().int() }),
  description: z.string(),
  recordedAt: z.string(),
  commentary: z.object({ text: z.string(), source: z.enum(['ai', 'fallback']) }).nullable(),
});
export type BallDTO = z.infer<typeof BallDTOSchema>;

export const MatchSummarySchema = z.object({
  id: z.string(),
  status: z.enum(['live', 'completed']),
  cycle: z.number().int(),
  format: z.literal('T20'),
  teams: z.object({ batting: TeamRefSchema, bowling: TeamRefSchema }),
  innings: z.union([z.literal(1), z.literal(2)]),
  score: ScoreSchema,
  lastSeq: z.number().int(),
});
export type MatchSummary = z.infer<typeof MatchSummarySchema>;
export const MatchesResponseSchema = z.object({ matches: z.array(MatchSummarySchema) });

/** GET /api/matches/:id/balls, with or without `limit`. */
export const BallsResponseSchema = z.object({ balls: z.array(BallDTOSchema) });

const StatusSchema = z.enum(['live', 'completed']);

export const BatterViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  position: z.number().int(),
  runs: z.number().int(),
  balls: z.number().int(),
  fours: z.number().int(),
  sixes: z.number().int(),
  strikeRate: z.number().nullable(),
  out: z.boolean(),
  dismissal: z.object({ kind: z.string().nullable(), bowler: z.string().nullable() }).nullable(),
});
export type BatterView = z.infer<typeof BatterViewSchema>;

export const BowlerViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  overs: z.string(),
  legalBalls: z.number().int(),
  maidens: z.number().int(),
  runs: z.number().int(),
  wickets: z.number().int(),
  economy: z.number().nullable(),
  wides: z.number().int(),
  noBalls: z.number().int(),
});
export type BowlerView = z.infer<typeof BowlerViewSchema>;

/** GET /api/matches/:id — everything on the scoreboard at one instant, `asOfSeq` (§9.8). */
export const MatchSnapshotSchema = MatchSummarySchema.extend({
  asOfSeq: z.number().int().nonnegative(),
  streamInstanceId: z.string(),
  result: z.string().nullable(),
  tossWinnerId: z.string(),
  battingFirstId: z.string(),
  inningsList: z.array(
    z.object({
      innings: z.union([z.literal(1), z.literal(2)]),
      team: TeamRefSchema,
      status: StatusSchema,
      endReason: z.string().nullable(),
      score: ScoreSchema,
    }),
  ),
  batters: z.array(BatterViewSchema.extend({ onStrike: z.boolean() })),
  bowler: BowlerViewSchema.nullable(),
  thisOver: z.object({
    over: z.number().int(),
    balls: z.array(z.object({ seq: z.number().int(), outcome: z.string() })),
  }),
  partnership: z.object({ runs: z.number().int(), balls: z.number().int() }),
  eligible: EligibleWindowSchema.nullable(),
});
export type MatchSnapshot = z.infer<typeof MatchSnapshotSchema>;

/** GET /api/matches/:id/scorecard */
export const ScorecardSchema = z.object({
  id: z.string(),
  cycle: z.number().int(),
  status: StatusSchema,
  result: z.string().nullable(),
  innings: z.array(
    z.object({
      innings: z.union([z.literal(1), z.literal(2)]),
      battingTeam: TeamRefSchema,
      bowlingTeam: TeamRefSchema,
      status: StatusSchema,
      endReason: z.string().nullable(),
      score: ScoreSchema,
      extras: z.object({
        wides: z.number().int(),
        noBalls: z.number().int(),
        byes: z.number().int(),
        legByes: z.number().int(),
        total: z.number().int(),
      }),
      batting: z.array(BatterViewSchema),
      bowling: z.array(BowlerViewSchema),
    }),
  ),
});
export type Scorecard = z.infer<typeof ScorecardSchema>;

/** I-09: optional admin controls. */
export const SIMULATE_OUTCOMES = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '6',
  'W',
  'Wd',
  'Nb',
  'B',
  'Lb',
] as const;
export const SimulateBodySchema = z
  .object({
    count: z.number().int().min(1).max(30).default(1),
    outcome: z.enum(SIMULATE_OUTCOMES).optional(),
  })
  .default({ count: 1 });
export type SimulateBody = z.infer<typeof SimulateBodySchema>;
export const SimulateResponseSchema = z.object({
  balls: z.array(BallDTOSchema),
  score: ScoreSchema,
});

/** The parts of GET /api/admin/diagnostics that the admin page shows. */
export const DiagnosticsSchema = z.object({
  ai: z.object({
    paused: z.boolean(),
    budget: z.object({ requests: z.object({ used: z.number(), limit: z.number() }) }),
  }),
  commentaryLast30Min: z.object({ ai: z.number(), fallback: z.number() }),
  waitingJobs: z.number(),
});

/** `since` and optional `limit` for GET /balls (plan §8.6). */
export const BallsQuerySchema = z.object({
  since: z
    .string()
    .regex(/^\d{1,15}$/, 'since must be a non-negative integer')
    .default('0')
    .transform(Number),
  limit: z
    .string()
    .regex(/^\d{1,4}$/, 'limit must be an integer')
    .transform(Number)
    .pipe(z.number().int().min(1).max(5000))
    .optional(),
  cycle: z
    .string()
    .regex(/^\d{1,9}$/)
    .transform(Number)
    .optional(),
});
