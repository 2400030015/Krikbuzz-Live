/**
 * Integer-based display formatters (plan §7.5). Every rate is computed from integers
 * and rounded half-up to 2 dp once, on the final value.
 */
import { BALLS_PER_OVER, MAX_LEGAL_BALLS } from './types.js';

/** round_half_up(numerator / denominator) for non-negative integers. */
function roundHalfUp(numerator: number, denominator: number): number {
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

/** Formats hundredths as "x.yy". */
function hundredths(h: number): string {
  return `${String(Math.floor(h / 100))}.${String(h % 100).padStart(2, '0')}`;
}

/** "13.4" for 82 legal balls. */
export function formatOvers(legalBalls: number): string {
  return `${String(Math.floor(legalBalls / BALLS_PER_OVER))}.${String(legalBalls % BALLS_PER_OVER)}`;
}

/** Runs per over; "0.00" before the first legal ball. */
export function currentRunRate(runs: number, legalBalls: number): string {
  if (legalBalls === 0) return '0.00';
  return hundredths(roundHalfUp(runs * BALLS_PER_OVER * 100, legalBalls));
}

export function runsRequired(target: number, runs: number): number {
  return Math.max(target - runs, 0);
}

export function ballsRemaining(legalBalls: number): number {
  return MAX_LEGAL_BALLS - legalBalls;
}

/**
 * Required run rate; null in innings 1 (no target), when no balls remain, or once the
 * target is reached.
 */
export function requiredRunRate(
  target: number | null,
  runs: number,
  legalBalls: number,
): string | null {
  if (target === null) return null;
  const remaining = ballsRemaining(legalBalls);
  const required = target - runs;
  if (remaining <= 0 || required <= 0) return null;
  return hundredths(roundHalfUp(required * BALLS_PER_OVER * 100, remaining));
}

/** Batting strike rate (runs per 100 balls); null before the first ball faced. */
export function strikeRate(runs: number, balls: number): string | null {
  if (balls === 0) return null;
  return hundredths(roundHalfUp(runs * 10_000, balls));
}

/** Bowling economy (runs per over); null before the first legal ball. */
export function economy(runsConceded: number, legalBalls: number): string | null {
  if (legalBalls === 0) return null;
  return hundredths(roundHalfUp(runsConceded * BALLS_PER_OVER * 100, legalBalls));
}
