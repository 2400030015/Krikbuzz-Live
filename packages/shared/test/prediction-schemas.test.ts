import { describe, expect, it } from 'vitest';
import { LeaderboardQuerySchema, PredictionBodySchema } from '../src/index.js';

describe('prediction body (§8.7)', () => {
  const ok = { innings: 1, over: 0, bucket: '6-10' };

  it('accepts the exact official body and strips unknown fields', () => {
    expect(PredictionBodySchema.parse({ ...ok, userId: 'someone-else' })).toEqual(ok);
  });

  it.each(['6–10', '6—10', ' 6-10 '])('normalises %j to 6-10', (bucket) => {
    expect(PredictionBodySchema.parse({ ...ok, bucket }).bucket).toBe('6-10');
  });

  it.each([
    ['missing innings', { over: 0, bucket: '0-5' }],
    ['missing over', { innings: 1, bucket: '0-5' }],
    ['missing bucket', { innings: 1, over: 0 }],
    ['innings 3', { ...ok, innings: 3 }],
    ['over 20', { ...ok, over: 20 }],
    ['over -1', { ...ok, over: -1 }],
    ['fractional over', { ...ok, over: 1.5 }],
    ['over as text', { ...ok, over: '1' }],
    ['unknown bucket', { ...ok, bucket: '5-10' }],
    ['cycle 0', { ...ok, cycle: 0 }],
    ['no body', undefined],
  ])('rejects %s', (_name, body) => {
    expect(PredictionBodySchema.safeParse(body).success).toBe(false);
  });
});

describe('leaderboard query (§8.8)', () => {
  it('defaults to 50 rows of the current cycle', () => {
    expect(LeaderboardQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(LeaderboardQuerySchema.parse({ limit: '100', cycle: '3' })).toEqual({
      limit: 100,
      cycle: 3,
    });
  });
  it.each([{ limit: '0' }, { limit: '101' }, { limit: 'x' }, { cycle: '0' }, { cycle: '-1' }])(
    'rejects %j',
    (q) => {
      expect(LeaderboardQuerySchema.safeParse(q).success).toBe(false);
    },
  );
});
