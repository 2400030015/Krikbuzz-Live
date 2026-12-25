import { z } from 'zod';

/** What a browser hands over when a fan turns wicket alerts on. */
export const PushSubscriptionBodySchema = z.object({
  endpoint: z.url().max(1024),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}=?$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}(==)?$/),
  }),
});
export type PushSubscriptionBody = z.infer<typeof PushSubscriptionBodySchema>;

export const PushUnsubscribeBodySchema = z.object({ endpoint: z.url().max(1024) });

/** `publicKey` is null when the server has no push keys: the site then hides the button. */
export const PushKeyResponseSchema = z.object({
  publicKey: z.string().nullable(),
  /** Alerts stop by themselves after this many hours, because the demo match never ends. */
  hours: z.number(),
});
export type PushKeyResponse = z.infer<typeof PushKeyResponseSchema>;

export const OkResponseSchema = z.object({ ok: z.literal(true) });
