import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ErrorEnvelopeSchema } from '@krikbuzz/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = buildApp({ config: loadConfig({ NODE_ENV: 'test' }), logger: false });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('GET /api/health (official contract)', () => {
  it('returns 200 with exactly {"status":"ok"}', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body).toBe('{"status":"ok"}');
  });
});

describe('unknown routes', () => {
  it('return 404 with the error envelope', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    const body = ErrorEnvelopeSchema.parse(res.json());
    expect(body.error.code).toBe('NOT_FOUND');
  });
});

describe('body limit', () => {
  it('rejects bodies over 16 KB with 413 and the envelope', async () => {
    const limited = buildApp({ config: loadConfig({ NODE_ENV: 'test' }), logger: false });
    limited.post('/__echo', () => ({ ok: true }));
    await limited.ready();
    const res = await limited.inject({
      method: 'POST',
      url: '/__echo',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ pad: 'x'.repeat(17 * 1024) }),
    });
    await limited.close();
    expect(res.statusCode).toBe(413);
    expect(ErrorEnvelopeSchema.parse(res.json()).error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});
