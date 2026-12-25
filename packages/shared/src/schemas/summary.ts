import { z } from 'zod';

/** The latest finished innings in three facts. The AI only chooses; the server writes them. */
export const InningsSummarySchema = z.object({
  cycle: z.number().int().positive(),
  innings: z.union([z.literal(1), z.literal(2)]),
  team: z.object({ name: z.string(), short: z.string() }),
  runs: z.number().int(),
  wickets: z.number().int(),
  overs: z.string(),
  highlights: z
    .array(z.object({ text: z.string(), evidenceSeqs: z.array(z.number().int()) }))
    .length(3),
  source: z.enum(['ai', 'fallback']),
});
export type InningsSummary = z.infer<typeof InningsSummarySchema>;
export const SummaryResponseSchema = z.object({ summary: InningsSummarySchema.nullable() });
export type SummaryResponse = z.infer<typeof SummaryResponseSchema>;
