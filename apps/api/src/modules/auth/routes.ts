import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../../config/env.js';
import { HttpError } from '../../lib/errors.js';
import { enforceRateLimit } from '../../lib/rate-limit.js';
import {
  authenticate,
  googleSignIn,
  login,
  signup,
  toPublicUser,
  type AuthDeps,
  type UserRow,
} from './service.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the requireUser / requireAdmin guards. */
    user: UserRow | null;
  }
  interface FastifyInstance {
    requireUser: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** For public routes that know signed-in fans: no token, or a bad one, means a visitor. */
    optionalUser: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export function registerAuth(app: FastifyInstance, deps: AuthDeps, config: AppConfig): void {
  app.decorateRequest('user', null);
  app.decorate('requireUser', async (request: FastifyRequest) => {
    request.user = await authenticate(deps, request.headers.authorization);
  });
  app.decorate('requireAdmin', async (request: FastifyRequest) => {
    request.user = await authenticate(deps, request.headers.authorization, { admin: true });
  });

  app.decorate('optionalUser', async (request: FastifyRequest) => {
    if (request.headers.authorization === undefined) return;
    try {
      request.user = await authenticate(deps, request.headers.authorization);
    } catch (err) {
      if (!(err instanceof HttpError) || err.statusCode !== 401) throw err;
    }
  });

  const authLimit = { limit: config.AUTH_RATE_LIMIT_PER_MIN, windowMs: 60_000 };
  const limitAuth = (request: FastifyRequest) =>
    enforceRateLimit(deps.pool, `auth:ip:${request.ip}`, authLimit);

  app.post('/api/auth/signup', async (request) => {
    await limitAuth(request);
    return signup(deps, request.body);
  });

  app.post('/api/auth/login', async (request) => {
    await limitAuth(request);
    return login(deps, request.body);
  });

  /** The client id is public by design. Null hides the button. */
  app.get('/api/auth/google', () => ({
    clientId: deps.google === null ? null : (config.GOOGLE_CLIENT_ID ?? null),
  }));
  app.post('/api/auth/google', async (request) => {
    await limitAuth(request);
    return googleSignIn(deps, request.body);
  });

  app.get('/api/me', { preHandler: app.requireUser }, (request) => {
    if (request.user === null) throw new Error('requireUser did not set user');
    return { user: toPublicUser(request.user) };
  });
}
