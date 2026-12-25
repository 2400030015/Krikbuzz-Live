import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import {
  PushSubscriptionBodySchema,
  PushUnsubscribeBodySchema,
  type PushKeyResponse,
} from '@krikbuzz/shared';
import { HttpError, validationError } from '../../lib/errors.js';
import { enforceRateLimit } from '../../lib/rate-limit.js';
import { PUSH_HOURS } from './sender.js';

const LIMIT = { limit: 10, windowMs: 60_000 };

/**
 * The browser makers' own push services. The server sends requests to this address, so any other
 * one is refused: a made-up address must never make it call something on a private network.
 */
const SERVICES =
  /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+(\.[a-z0-9-]+)*\.(push\.apple\.com|notify\.windows\.com))$/;

function isPushService(endpoint: string): boolean {
  const u = new URL(endpoint);
  return u.protocol === 'https:' && u.port === '' && u.username === '' && SERVICES.test(u.hostname);
}

export function registerPushRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  publicKey: string | null,
): void {
  app.get('/api/push/key', (): PushKeyResponse => ({ publicKey, hours: PUSH_HOURS }));

  /** No account needed, and none is stored with it. Turning alerts on again starts the hours afresh. */
  app.post('/api/push/subscriptions', async (request) => {
    if (publicKey === null) throw new HttpError(404, 'NOT_FOUND', 'Alerts are not set up');
    const body = PushSubscriptionBodySchema.safeParse(request.body);
    if (!body.success) throw validationError(body.error);
    const { endpoint, keys } = body.data;
    if (!isPushService(endpoint)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Not a known push service');
    }
    await enforceRateLimit(pool, `push:${request.ip}`, LIMIT);
    await pool.query(
      `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth)
       VALUES (gen_random_uuid(), $1, $2, $3)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth, failure_count = 0, created_at = now()`,
      [endpoint, keys.p256dh, keys.auth],
    );
    await pool.query(
      'DELETE FROM push_subscriptions WHERE created_at < now() - make_interval(hours => $1)',
      [PUSH_HOURS],
    );
    return { ok: true };
  });

  /** The endpoint is a long secret address, so knowing it is enough to turn it off. */
  app.delete('/api/push/subscriptions', async (request) => {
    const body = PushUnsubscribeBodySchema.safeParse(request.body);
    if (!body.success) throw validationError(body.error);
    await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [body.data.endpoint]);
    return { ok: true };
  });
}
