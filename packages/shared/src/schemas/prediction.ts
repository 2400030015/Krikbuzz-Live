import { z } from 'zod';

/** Request and response shapes for predictions and the leaderboard (plan §8.7, §8.8). */

const InningsNoSchema = z.union([z.literal(1), z.literal(2)]);
const CycleSchema = z.number().int().positive();

/** `6–10` with an en or em dash (or a minus sign) means the same bucket as `6-10`. */
export const BucketInputSchema = z
  .string()
  .transform((s) => s.trim().replace(/[\u2012-\u2015\u2212]/g, '-'))
  .pipe(z.enum(['0-5', '6-10', '11+']));

/** Official body `{innings, over, bucket}`; `over` is 0-based. `cycle` is optional and additive. */
export const PredictionBodySchema = z.object({
  innings: InningsNoSchema,
  over: z.number().int().min(0).max(19),
  bucket: BucketInputSchema,
  cycle: CycleSchema.optional(),
});
export type PredictionBody = z.infer<typeof PredictionBodySchema>;

/** The only over that can be predicted right now (I-17). */
export const EligibleWindowSchema = z.object({
  cycle: CycleSchema,
  innings: InningsNoSchema,
  over: z.number().int().min(0).max(19),
  windowId: z.string(),
});
export type EligibleWindow = z.infer<typeof EligibleWindowSchema>;

export const PredictionSchema = z.object({
  id: z.string(),
  matchId: z.string(),
  cycle: CycleSchema,
  innings: InningsNoSchema,
  over: z.number().int().min(0).max(19),
  bucket: z.enum(['0-5', '6-10', '11+']),
  status: z.enum(['pending', 'settled', 'void']),
  createdAt: z.string(),
});
export type Prediction = z.infer<typeof PredictionSchema>;
export const PredictionResponseSchema = z.object({ prediction: PredictionSchema });

export const MyPredictionSchema = PredictionSchema.extend({
  result: z
    .object({
      points: z.number().int(),
      outcome: z.enum(['exact', 'adjacent', 'miss', 'void']),
      runs: z.number().int().nullable(),
      bucket: z.enum(['0-5', '6-10', '11+']).nullable(),
    })
    .nullable(),
});
export type MyPrediction = z.infer<typeof MyPredictionSchema>;
export const MyPredictionsResponseSchema = z.object({
  predictions: z.array(MyPredictionSchema),
  eligible: EligibleWindowSchema.nullable(),
});
export type MyPredictionsResponse = z.infer<typeof MyPredictionsResponseSchema>;

export const LeaderboardRowSchema = z.object({
  rank: z.number().int().positive(),
  userId: z.string(),
  name: z.string(),
  points: z.number().int(),
  exact: z.number().int(),
  adjacent: z.number().int(),
  settled: z.number().int(),
});
export type LeaderboardRow = z.infer<typeof LeaderboardRowSchema>;
export const LeaderboardResponseSchema = z.object({
  leaderboard: z.array(LeaderboardRowSchema),
  cycle: CycleSchema,
  leaderboardVersion: z.number().int().nonnegative(),
  me: z.object({ rank: z.number().int().positive(), points: z.number().int() }).optional(),
});
export type LeaderboardResponse = z.infer<typeof LeaderboardResponseSchema>;

const queryInt = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number);
export const LeaderboardQuerySchema = z.object({
  cycle: queryInt.pipe(CycleSchema).optional(),
  limit: queryInt.pipe(z.number().int().min(1).max(100)).default(50),
});
export const MyPredictionsQuerySchema = z.object({ cycle: queryInt.pipe(CycleSchema).optional() });
