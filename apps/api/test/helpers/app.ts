import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { GoogleVerifier } from '../../src/modules/auth/google.js';
import type { LlmProvider } from '../../src/modules/ai/provider.js';
import type { DbHandle } from '../../src/db/client.js';

export const TEST_JWT_SECRET = 'integration-test-secret-0123456789abcdefghij';

export function testConfig(extra: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.DATABASE_URL,
    JWT_SECRET: TEST_JWT_SECRET,
    ...extra,
  });
}

export async function buildTestApp(
  db: DbHandle,
  options: {
    env?: Record<string, string>;
    loggerInstance?: FastifyBaseLogger;
    llm?: LlmProvider;
    google?: GoogleVerifier;
    setup?: (app: FastifyInstance) => void;
  } = {},
): Promise<FastifyInstance> {
  const app = buildApp({
    config: testConfig(options.env),
    db,
    ...(options.llm === undefined ? {} : { llm: options.llm }),
    ...(options.google === undefined ? {} : { google: options.google }),
    ...(options.loggerInstance === undefined
      ? { logger: false }
      : { loggerInstance: options.loggerInstance }),
  });
  options.setup?.(app);
  await app.ready();
  return app;
}

/** A random client IP so per-IP rate limits do not couple unrelated tests. */
export const randomIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export const uniqueEmail = (tag = 'fan') => `${tag}-${randomUUID()}@example.com`;

export const GOOD_PASSWORD = 'cover-drive-42';
