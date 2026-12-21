import { z } from 'zod';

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
