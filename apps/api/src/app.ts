import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import { errorEnvelope, type HealthResponse } from '@krikbuzz/shared';
import { resolveJwtSecret, type AppConfig } from './config/env.js';
import type { DbHandle } from './db/client.js';
import { HttpError } from './lib/errors.js';
import { createJwtService } from './modules/auth/jwt.js';
import { registerAuth } from './modules/auth/routes.js';
import { registerMatchRoutes } from './modules/matches/routes.js';
import { registerOpsRoutes } from './modules/ops/routes.js';

/** Paths never written to logs (plan §14 "Logging"). */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'password',
  'token',
  '*.password',
  '*.token',
  '*.jwt',
  '*.passwordHash',
  '*.password_hash',
  '*.p256dh',
  '*.auth',
];

export interface BuildAppOptions {
  config: AppConfig;
  /** Logger options (default: pino with redaction) or `false` to disable. */
  logger?: FastifyServerOptions['logger'];
  /** A ready logger (used by tests to capture output); takes precedence over `logger`. */
  loggerInstance?: FastifyBaseLogger;
  /** Database; without it only the health endpoint is served. */
  db?: DbHandle;
}

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

export function buildApp({ config, logger, loggerInstance, db }: BuildAppOptions): FastifyInstance {
  const loggerOptions: Pick<FastifyServerOptions, 'logger' | 'loggerInstance'> =
    loggerInstance !== undefined
      ? { loggerInstance }
      : {
          logger: logger ?? {
            level: config.LOG_LEVEL,
            redact: { paths: LOG_REDACT_PATHS, censor: '[redacted]' },
          },
        };
  const app = Fastify({
    ...loggerOptions,
    bodyLimit: 16 * 1024,
    trustProxy: config.TRUST_PROXY,
  }) as unknown as FastifyInstance;

  app.get('/api/health', (): HealthResponse => ({ status: 'ok' }));

  if (db !== undefined) {
    const jwt = createJwtService(
      resolveJwtSecret(config, (m) => {
        app.log.warn(m);
      }),
      config.JWT_TTL,
    );
    registerAuth(app, { pool: db.pool, db: db.db, jwt }, config);
    registerMatchRoutes(app, db.pool);
    registerOpsRoutes(app, db.pool, config.STREAM_PUBLIC_ID);
  }

  app.setNotFoundHandler(async (request, reply) => {
    return reply
      .code(404)
      .send(errorEnvelope('NOT_FOUND', `Route ${request.method} ${request.url} not found`));
  });

  app.setErrorHandler<FastifyError | HttpError>(async (error, request, reply) => {
    if (error instanceof HttpError) {
      if (error.headers !== undefined) void reply.headers(error.headers);
      return reply
        .code(error.statusCode)
        .send(errorEnvelope(error.code, error.message, error.details));
    }
    const status =
      typeof error.statusCode === 'number' && error.statusCode >= 400 ? error.statusCode : 500;
    if (status >= 500) request.log.error({ err: error }, 'unhandled error');
    const code = status >= 500 ? 'INTERNAL_ERROR' : (STATUS_CODES[status] ?? 'REQUEST_ERROR');
    const message = status >= 500 ? 'Internal server error' : error.message;
    return reply.code(status).send(errorEnvelope(code, message));
  });

  return app;
}
