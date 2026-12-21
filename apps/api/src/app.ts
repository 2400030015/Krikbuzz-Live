import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import { errorEnvelope, type HealthResponse } from '@krikbuzz/shared';
import type { AppConfig } from './config/env.js';

/** Paths never written to logs (plan §14 "Logging"). */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  '*.password',
  '*.token',
  '*.jwt',
  '*.p256dh',
  '*.auth',
];

export interface BuildAppOptions {
  config: AppConfig;
  logger?: FastifyServerOptions['logger'];
}

export function buildApp({ config, logger }: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: logger ?? {
      level: config.LOG_LEVEL,
      redact: { paths: LOG_REDACT_PATHS, censor: '[redacted]' },
    },
    bodyLimit: 16 * 1024,
    trustProxy: true,
  });

  app.get('/api/health', (): HealthResponse => ({ status: 'ok' }));

  app.setNotFoundHandler(async (request, reply) => {
    return reply
      .code(404)
      .send(errorEnvelope('NOT_FOUND', `Route ${request.method} ${request.url} not found`));
  });

  app.setErrorHandler<FastifyError>(async (error, request, reply) => {
    const status =
      typeof error.statusCode === 'number' && error.statusCode >= 400 ? error.statusCode : 500;
    if (status >= 500) request.log.error({ err: error }, 'unhandled error');
    const code =
      status === 413
        ? 'PAYLOAD_TOO_LARGE'
        : status === 400
          ? 'BAD_REQUEST'
          : status >= 500
            ? 'INTERNAL_ERROR'
            : 'REQUEST_ERROR';
    const message = status >= 500 ? 'Internal server error' : error.message;
    return reply.code(status).send(errorEnvelope(code, message));
  });

  return app;
}
