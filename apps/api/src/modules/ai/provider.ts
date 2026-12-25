import { z } from 'zod';

export interface LlmRequest<T> {
  system: string;
  user: string;
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  temperature: number;
  deadlineMs: number;
  signal?: AbortSignal;
}

export type LlmFailure =
  'timeout' | 'rate_limited' | 'invalid_output' | 'unavailable' | 'no_key' | 'budget';

export type LlmResult<T> =
  | { ok: true; data: T; model: string; latencyMs: number; tokens: number }
  | { ok: false; reason: LlmFailure; detail?: string };

/** Never throws: every problem is a failure result the caller has a fallback for (plan §12.1). */
export interface LlmProvider {
  readonly model: string | null;
  generateJson<T>(req: LlmRequest<T>): Promise<LlmResult<T>>;
}

/** Used when no key is configured. */
export const nullProvider: LlmProvider = {
  model: null,
  generateJson: () => Promise.resolve({ ok: false, reason: 'no_key' }),
};

const GeminiReplySchema = z.object({
  candidates: z
    .array(
      z.object({
        finishReason: z.string().optional(),
        content: z
          .object({
            parts: z
              .array(z.object({ text: z.string().optional(), thought: z.boolean().optional() }))
              .default([]),
          })
          .optional(),
      }),
    )
    .default([]),
  usageMetadata: z.object({ totalTokenCount: z.number().default(0) }).optional(),
});

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Gemini `generateContent` with JSON-schema output: stateless, so Google keeps no conversation.
 * https://ai.google.dev/gemini-api/docs/generate-content/structured-output
 */
export function geminiProvider(o: {
  apiKey: string;
  model: string;
  baseUrl?: string;
}): LlmProvider {
  const url = `${o.baseUrl ?? BASE}/${encodeURIComponent(o.model)}:generateContent`;
  return {
    model: o.model,
    async generateJson(req) {
      const started = Date.now();
      const timeout = AbortSignal.timeout(Math.max(1, Math.floor(req.deadlineMs)));
      const signal = req.signal === undefined ? timeout : AbortSignal.any([timeout, req.signal]);
      const schema: Record<string, unknown> = { ...z.toJSONSchema(req.schema) };
      delete schema.$schema;
      try {
        const res = await fetch(url, {
          method: 'POST',
          // The key travels in a header so it can never end up in a logged URL.
          headers: { 'content-type': 'application/json', 'x-goog-api-key': o.apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: req.system }] },
            contents: [{ role: 'user', parts: [{ text: req.user }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseJsonSchema: schema,
              maxOutputTokens: req.maxOutputTokens,
              temperature: req.temperature,
            },
          }),
          signal,
        });
        if (!res.ok) {
          await res.body?.cancel();
          return {
            ok: false,
            reason: res.status === 429 ? 'rate_limited' : 'unavailable',
            detail: `HTTP ${String(res.status)}`,
          };
        }
        const reply = GeminiReplySchema.parse(await res.json());
        const text = (reply.candidates[0]?.content?.parts ?? [])
          .filter((p) => p.thought !== true)
          .map((p) => p.text ?? '')
          .join('');
        const parsed = req.schema.safeParse(JSON.parse(text));
        if (!parsed.success) return { ok: false, reason: 'invalid_output', detail: 'schema' };
        return {
          ok: true,
          data: parsed.data,
          model: o.model,
          latencyMs: Date.now() - started,
          tokens: reply.usageMetadata?.totalTokenCount ?? 0,
        };
      } catch (err) {
        if (timeout.aborted) return { ok: false, reason: 'timeout' };
        if (err instanceof SyntaxError || err instanceof z.ZodError) {
          return { ok: false, reason: 'invalid_output', detail: 'not the expected JSON' };
        }
        return { ok: false, reason: 'unavailable', detail: 'network' };
      }
    },
  };
}
