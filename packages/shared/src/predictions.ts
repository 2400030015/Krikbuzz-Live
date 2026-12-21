/** Over-runs prediction buckets and scoring (plan §10.1, I-03, I-04). */
export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];
export type PredictionOutcome = 'exact' | 'adjacent' | 'miss';

export function bucketOf(runs: number): Bucket {
  return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
}

export function scorePrediction(
  predicted: Bucket,
  actual: Bucket,
): { points: 0 | 3 | 10; outcome: PredictionOutcome } {
  const d = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return d === 0
    ? { points: 10, outcome: 'exact' }
    : d === 1
      ? { points: 3, outcome: 'adjacent' }
      : { points: 0, outcome: 'miss' };
}
