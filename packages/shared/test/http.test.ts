import { describe, expect, it } from 'vitest';
import { ErrorEnvelopeSchema, HealthResponseSchema, errorEnvelope } from '../src/index.js';

describe('HealthResponseSchema', () => {
  it('accepts exactly {"status":"ok"}', () => {
    expect(HealthResponseSchema.parse({ status: 'ok' })).toEqual({ status: 'ok' });
  });

  it('rejects other statuses and extra fields', () => {
    expect(HealthResponseSchema.safeParse({ status: 'up' }).success).toBe(false);
    expect(HealthResponseSchema.safeParse({ status: 'ok', uptime: 1 }).success).toBe(false);
  });
});

describe('errorEnvelope', () => {
  it('builds a valid envelope without details', () => {
    expect(errorEnvelope('NOT_FOUND', 'Route not found')).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route not found' },
    });
  });

  it('keeps details when given', () => {
    const env = errorEnvelope('VALIDATION_ERROR', 'Invalid body', { path: 'over' });
    expect(ErrorEnvelopeSchema.parse(env).error.details).toEqual({ path: 'over' });
  });

  it('rejects codes that are not UPPER_SNAKE', () => {
    expect(() => errorEnvelope('notFound', 'x')).toThrow();
  });
});
