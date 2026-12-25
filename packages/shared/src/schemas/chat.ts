import { z } from 'zod';

/** Fan chat (plan §8.9): official body `{text}`. */
export const CHAT_MAX = 280;

// Control characters and marks that reorder the text around them.
const FORBIDDEN = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;

export const ChatBodySchema = z.object({
  text: z
    .string()
    .transform((s) => s.replace(/\s+/g, ' ').trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(CHAT_MAX)
        .refine((s) => !FORBIDDEN.test(s), 'text has characters that are not allowed')
        .refine((s) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(s), 'text must have something to read'),
    ),
});
export type ChatBody = z.infer<typeof ChatBodySchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  /** Without gaps per match, so a client can tell when it missed one. */
  chatSeq: z.number().int().positive(),
  matchId: z.string(),
  user: z.object({ id: z.string(), name: z.string() }),
  text: z.string(),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export const ChatResponseSchema = z.object({ message: ChatMessageSchema });

const seq = z
  .string()
  .regex(/^\d{1,15}$/, 'must be a non-negative integer')
  .transform(Number)
  .optional();
export const ChatQuerySchema = z
  .object({
    afterSeq: seq,
    beforeSeq: seq,
    limit: z
      .string()
      .regex(/^\d{1,3}$/, 'limit must be an integer')
      .default('50')
      .transform(Number)
      .pipe(z.number().int().min(1).max(200)),
  })
  .refine((q) => q.afterSeq === undefined || q.beforeSeq === undefined, {
    error: 'use afterSeq or beforeSeq, not both',
  });

/** Oldest first. `hasMore` means more in the direction asked for. */
export const ChatListSchema = z.object({
  messages: z.array(ChatMessageSchema),
  hasMore: z.boolean(),
});
export type ChatList = z.infer<typeof ChatListSchema>;
