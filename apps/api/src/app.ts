import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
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
import { Metrics } from './lib/metrics.js';
import { AiGateway } from './modules/ai/gateway.js';
import { geminiProvider, nullProvider, type LlmProvider } from './modules/ai/provider.js';
import { registerAskRoutes } from './modules/ask/routes.js';
import { registerChatRoutes } from './modules/chat/routes.js';
import { googleVerifier, type GoogleVerifier } from './modules/auth/google.js';
import { createJwtService } from './modules/auth/jwt.js';
import { registerAuth } from './modules/auth/routes.js';
import { registerMatchRoutes } from './modules/matches/routes.js';
import { registerPredictionRoutes } from './modules/predictions/routes.js';
import { registerPushRoutes } from './modules/push/routes.js';
import { sendWicketAlerts, webPushTransport, type PushTransport } from './modules/push/sender.js';
import { redisBus, type Bus } from './modules/realtime/bus.js';
import type { CommittedDelivery } from './modules/sim/commit.js';
import { summariseInnings } from './modules/summary/service.js';
import { registerOpsRoutes } from './modules/ops/routes.js';
import { Hub, type HubHooks } from './modules/realtime/hub.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** The WebSocket hub; null when the app runs without a database. */
    hub: Hub | null;
    metrics: Metrics;
    ai: AiGateway;
    /** Everything that follows a committed ball. Never throws and never delays the next one. */
    deliver: (d: CommittedDelivery) => Promise<void>;
  }
}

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
  'GEMINI_API_KEY',
  '*.GEMINI_API_KEY',
  '*.apiKey',
];

export interface BuildAppOptions {
  config: AppConfig;
  /** Logger options (default: pino with redaction) or `false` to disable. */
  logger?: FastifyServerOptions['logger'];
  /** A ready logger (used by tests to capture output); takes precedence over `logger`. */
  loggerInstance?: FastifyBaseLogger;
  /** Database; without it only the health endpoint is served. */
  db?: DbHandle;
  /** The AI provider (default: Gemini when a key is configured); tests pass fakes. */
  llm?: LlmProvider;
  /** Sends browser notifications (default: Web Push when keys are configured). */
  push?: PushTransport;
  /** Checks Google sign-ins (default: with Google's keys when GOOGLE_CLIENT_ID is set). */
  google?: GoogleVerifier;
  /** The link to other servers (default: Redis when REDIS_URL is set). */
  bus?: Bus;
  /** WebSocket hub tuning and test hooks; `false` disables the hub. */
  realtime?:
    | false
    | {
        hooks?: HubHooks;
        heartbeatMs?: number;
        reconcileMs?: number;
        notifyGraceMs?: number;
        ringCapacity?: number;
      };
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

export function buildApp({
  config,
  logger,
  loggerInstance,
  db,
  realtime,
  llm,
  push,
  google,
  bus,
}: BuildAppOptions): FastifyInstance {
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

  const share = (limit: number) => Math.floor(limit / config.API_INSTANCES);
  const metrics = new Metrics();
  app.decorate('metrics', metrics);
  app.decorate(
    'ai',
    new AiGateway({
      provider:
        llm ??
        (config.GEMINI_API_KEY === undefined
          ? nullProvider
          : geminiProvider({ apiKey: config.GEMINI_API_KEY, model: config.GEMINI_MODEL })),
      requestsPerMinute: share(config.AI_REQUESTS_PER_MINUTE),
      dailyRequests: share(config.AI_DAILY_REQUEST_BUDGET),
      dailyTokens: share(config.AI_DAILY_TOKEN_BUDGET),
    }),
  );
  let hub: Hub | null = null;
  if (db !== undefined && config.DATABASE_URL !== undefined && realtime !== false) {
    const link =
      bus ?? (config.REDIS_URL === undefined ? undefined : redisBus(config.REDIS_URL, app.log));
    hub = new Hub({
      pool: db.pool,
      connectionString: config.DATABASE_URL,
      instanceId: config.INSTANCE_ID,
      allowedOrigins: config.ALLOWED_ORIGINS,
      trustProxy: config.TRUST_PROXY,
      maxConnectionsPerIp: config.WS_MAX_CONN_PER_IP,
      metrics,
      log: app.log,
      ...(link === undefined ? {} : { bus: link }),
      ...realtime,
    });
    const h = hub;
    // Boot order (plan §9.4): the hub subscribes and reads last_seq before listen() accepts.
    app.addHook('onReady', () => h.start(app.server));
    app.addHook('preClose', () => h.stop());
  }
  app.decorate('hub', hub);

  const vapid = { publicKey: config.VAPID_PUBLIC_KEY, privateKey: config.VAPID_PRIVATE_KEY };
  const transport =
    push ??
    (vapid.publicKey === undefined || vapid.privateKey === undefined
      ? null
      : webPushTransport({
          subject: config.VAPID_SUBJECT,
          publicKey: vapid.publicKey,
          privateKey: vapid.privateKey,
        }));
  // Extras after a ball run on their own: a slow AI or push service holds nothing up.
  const extras = new Set<Promise<void>>();
  const inBackground = (what: string, work: Promise<unknown>) => {
    const p = work
      .then(() => undefined)
      .catch((err: unknown) => {
        app.log.warn({ err }, `${what} failed`);
      })
      .finally(() => extras.delete(p));
    extras.add(p);
  };
  app.addHook('onClose', async () => {
    await Promise.all(extras);
  });
  app.decorate('deliver', async (d: CommittedDelivery) => {
    await hub?.publishCommitted(d);
    if (db === undefined) return;
    if (transport !== null) inBackground('wicket alerts', sendWicketAlerts(db.pool, transport, d));
    const publicId = hub?.publicIdOf(d.streamId);
    if (d.inningsEnded && publicId !== undefined) {
      const watched = hub?.watchedStreams().includes(d.streamId) === true;
      inBackground(
        'innings summary',
        summariseInnings(db.pool, app.ai, d, publicId, watched).then((ev) => {
          if (ev !== null) hub?.publishEvent(publicId, ev);
        }),
      );
    }
  });

  if (db !== undefined) {
    const jwt = createJwtService(
      resolveJwtSecret(config, (m) => {
        app.log.warn(m);
      }),
      config.JWT_TTL,
    );
    const clientId = config.GOOGLE_CLIENT_ID;
    const verifyGoogle = google ?? (clientId === undefined ? null : googleVerifier(clientId));
    registerAuth(app, { pool: db.pool, db: db.db, jwt, google: verifyGoogle }, config);
    registerMatchRoutes(app, db.pool, (d) => app.deliver(d));
    registerPushRoutes(app, db.pool, transport === null ? null : (vapid.publicKey ?? null));
    registerPredictionRoutes(app, db.pool);
    registerAskRoutes(app, db.pool);
    registerChatRoutes(app, db.pool, (publicId, ev) => app.hub?.publishEvent(publicId, ev));
    registerOpsRoutes(app, db.pool, config.STREAM_PUBLIC_ID, config.METRICS_TOKEN);
  }

  // Same-origin SPA (plan §4.1): hashed assets cached for a year, index.html never cached.
  const publicDir =
    config.PUBLIC_DIR !== undefined && existsSync(resolve(config.PUBLIC_DIR, 'index.html'))
      ? resolve(config.PUBLIC_DIR)
      : null;
  if (publicDir !== null) {
    void app.register(fastifyStatic, {
      root: publicDir,
      wildcard: false,
      index: false,
      setHeaders: (res, path) => {
        void res.header(
          'Cache-Control',
          /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    // Client-side routes: any GET outside /api and /ws that accepts HTML gets the SPA shell.
    if (
      publicDir !== null &&
      request.method === 'GET' &&
      !request.url.startsWith('/api') &&
      !request.url.startsWith('/ws') &&
      (request.headers.accept ?? '').includes('text/html')
    ) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    }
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
