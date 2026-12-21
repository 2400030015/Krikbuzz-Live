import { describe, expect, it } from 'vitest';
import { bucketOf, scorePrediction } from '../src/index.js';

describe('prediction buckets and scoring (plan §10.1)', () => {
  it.each([
    [0, '0-5'],
    [5, '0-5'],
    [6, '6-10'],
    [10, '6-10'],
    [11, '11+'],
    [36, '11+'],
  ] as const)('%i runs → %s', (runs, bucket) => {
    expect(bucketOf(runs)).toBe(bucket);
  });

  it('matches the scoring matrix', () => {
    expect(scorePrediction('0-5', '0-5')).toEqual({ points: 10, outcome: 'exact' });
    expect(scorePrediction('0-5', '6-10')).toEqual({ points: 3, outcome: 'adjacent' });
    expect(scorePrediction('6-10', '11+')).toEqual({ points: 3, outcome: 'adjacent' });
    expect(scorePrediction('0-5', '11+')).toEqual({ points: 0, outcome: 'miss' });
    expect(scorePrediction('11+', '0-5')).toEqual({ points: 0, outcome: 'miss' });
  });
});
