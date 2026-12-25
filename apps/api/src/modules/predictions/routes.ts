import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import {
  LeaderboardQuerySchema,
  MyPredictionsQuerySchema,
  PredictionBodySchema,
} from '@krikbuzz/shared';
import { HttpError, unauthorized, validationError } from '../../lib/errors.js';
import { leaderboard, myPredictions, submitPrediction } from './service.js';

type MatchRequest = FastifyRequest<{ Params: { id: string } }>;

export function registerPredictionRoutes(app: FastifyInstance, pool: pg.Pool): void {
  /** §8.7 — official body `{innings, over, bucket}`; only the next over is accepted. */
  app.post(
    '/api/matches/:id/predictions',
    { preHandler: app.requireUser },
    async (request: MatchRequest) => {
      if (request.user === null) throw unauthorized();
      const body = PredictionBodySchema.safeParse(request.body);
      if (!body.success) throw validationError(body.error);
      return {
        prediction: await submitPrediction(pool, request.params.id, request.user.id, body.data),
      };
    },
  );

  app.get(
    '/api/matches/:id/predictions/me',
    { preHandler: app.requireUser },
    async (request: MatchRequest) => {
      if (request.user === null) throw unauthorized();
      const q = MyPredictionsQuerySchema.safeParse(request.query);
      if (!q.success) throw validationError(q.error);
      return myPredictions(pool, request.params.id, request.user.id, q.data.cycle);
    },
  );

  /** §8.8 — public; a valid token adds `me`, and an expired one is treated as anonymous. */
  app.get('/api/matches/:id/leaderboard', async (request: MatchRequest, reply) => {
    const q = LeaderboardQuerySchema.safeParse(request.query);
    if (!q.success) throw validationError(q.error);
    if (request.headers.authorization !== undefined) {
      try {
        await app.requireUser(request, reply);
      } catch (err) {
        if (!(err instanceof HttpError) || err.statusCode !== 401) throw err;
      }
    }
    return leaderboard(pool, request.params.id, {
      cycle: q.data.cycle,
      limit: q.data.limit,
      userId: request.user?.id ?? null,
    });
  });
}
