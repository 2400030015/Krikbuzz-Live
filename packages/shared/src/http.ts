import { z } from 'zod';

/** `GET /api/health` — exact official body. */
export const HealthResponseSchema = z.object({ status: z.literal('ok') }).strict();
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/** Error envelope used by every non-2xx response (plan §8.1). */
export const ErrorCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]*$/);

export const ErrorEnvelopeSchema = z
  .object({
    error: z
      .object({
        code: ErrorCodeSchema,
        message: z.string().min(1),
        details: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
  })
  .strict();
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

export function errorEnvelope(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): ErrorEnvelope {
  return ErrorEnvelopeSchema.parse({
    error: details === undefined ? { code, message } : { code, message, details },
  });
}
