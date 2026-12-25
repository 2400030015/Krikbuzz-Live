import { z } from 'zod';

/** "Ask the match" (plan §8.10): official body `{question}` and answer `{answer}`. */
export const AskBodySchema = z.object({
  question: z.string().trim().min(1).max(300),
});
export type AskBody = z.infer<typeof AskBodySchema>;

export const AskResponseSchema = z.object({
  answer: z.string(),
  /** The stored facts behind the answer, with the balls they come from. */
  evidence: z.array(
    z.object({ label: z.string(), value: z.string(), seqs: z.array(z.number().int()) }),
  ),
  /** Who understood the question: the AI, or the ready-made rules. Never who made the answer. */
  source: z.enum(['ai', 'fallback']),
  intent: z.string(),
  asOfSeq: z.number().int(),
});
export type AskResponse = z.infer<typeof AskResponseSchema>;
