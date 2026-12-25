import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { HttpError } from '../../lib/errors.js';
import { leaderPresent } from '../sim/simulator.js';

/** Last ball older than this means the feed is degraded (statement: a ball every 3 s). */
export const MAX_BALL_AGE_MS = 3000;

export function registerOpsRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  streamPublicId: string,
  metricsToken?: string,
): void {
  /** Prometheus metrics (plan §9.7), bearer METRICS_TOKEN; absent token config → 404. */
  app.get('/api/metrics', async (request, reply) => {
    if (metricsToken === undefined)
      throw new HttpError(404, 'NOT_FOUND', 'Route GET /api/metrics not found');
    const given = request.headers.authorization ?? '';
    const expected = `Bearer ${metricsToken}`;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      throw new HttpError(401, 'UNAUTHORIZED', 'Invalid metrics token');
    return reply.type('text/plain; version=0.0.4').send(app.metrics.render());
  });

  /** Shows whether the AI is really used, and why not (plan §12.6). Never contains the key. */
  app.get('/api/admin/diagnostics', { preHandler: app.requireAdmin }, async () => {
    const [lines, jobs] = await Promise.all([
      pool.query<{ ai: number; fallback: number }>(
        `SELECT count(*) FILTER (WHERE source = 'ai')::int AS ai,
                count(*) FILTER (WHERE source = 'fallback')::int AS fallback
           FROM ai_commentary WHERE created_at > now() - interval '30 minutes'`,
      ),
      pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM outbox_events WHERE status IN ('pending', 'leased')`,
      ),
    ]);
    return {
      ai: app.ai.diagnostics(),
      commentaryLast30Min: lines.rows[0],
      waitingJobs: jobs.rows[0]?.n,
    };
  });

  /** For load-test clients to estimate clock offset (plan §8.2). */
  app.get('/api/time', () => ({ serverTime: Date.now() }));

  /**
   * Readiness: 503 only when the database is unreachable (this instance cannot serve).
   * A stalled feed or missing leader is reported as `degraded` with 200, because reads
   * and replay still work.
   */
  app.get('/api/ready', async (_request, reply) => {
    try {
      const r = await pool.query<{ id: string; age_ms: number | null }>(
        `SELECT s.id,
                (SELECT (extract(epoch FROM clock_timestamp() - b.recorded_at) * 1000)::int
                   FROM balls b WHERE b.stream_id = s.id AND b.seq = s.last_seq) AS age_ms
           FROM match_streams s WHERE s.public_id = $1`,
        [streamPublicId],
      );
      const row = r.rows[0];
      const leader = row === undefined ? false : await leaderPresent(pool, row.id);
      const lastBallAgeMs = row?.age_ms ?? null;
      const feedOk = leader && lastBallAgeMs !== null && lastBallAgeMs < MAX_BALL_AGE_MS;
      return {
        status: feedOk ? 'ready' : 'degraded',
        checks: { db: 'ok', leader, lastBallAgeMs },
      };
    } catch (err) {
      app.log.warn({ err }, 'readiness check failed');
      return reply.code(503).send({ status: 'unavailable', checks: { db: 'down' } });
    }
  });
}
