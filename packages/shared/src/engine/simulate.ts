/**
 * Whole-match driver over the pure engine: used by calibration and property tests, and
 * the same step functions the P4 simulator calls one delivery at a time.
 */
import { generateOutcome, type OutcomeCategory } from './outcome.js';
import { RNG_TAG, rngFor } from './rng.js';
import { applyDelivery, matchResult, selectNextBowler, startInnings } from './rules.js';
import type { BallFacts, DeliveryResult, EngineTeam, InningsState, MatchResult } from './types.js';

export interface StepContext {
  seed: number;
  battingTeam: EngineTeam;
  bowlingTeam: EngineTeam;
}

/** Ensures a bowler is on for the next delivery (stateless RNG keyed by innings and over). */
export function ensureBowler(state: InningsState, ctx: StepContext): InningsState {
  if (state.status !== 'live' || state.currentBowlerId !== null) return state;
  const over = state.legalBalls / 6;
  return selectNextBowler(
    state,
    ctx.bowlingTeam,
    rngFor(ctx.seed, state.inningsNo, over, RNG_TAG.bowler),
  );
}

/** Generates and applies the next delivery. Deterministic in (seed, innings, delivery index). */
export function simulateDelivery(
  state: InningsState,
  ctx: StepContext,
  force?: OutcomeCategory,
): DeliveryResult {
  const ready = ensureBowler(state, ctx);
  const rng = rngFor(ctx.seed, ready.inningsNo, ready.deliveryIndex + 1, RNG_TAG.delivery);
  return applyDelivery(ready, generateOutcome({ state: ready, ...ctx }, rng, force));
}

export interface TossResult {
  tossWinnerId: string;
  battingFirstId: string;
}

export function toss(seed: number, teamA: EngineTeam, teamB: EngineTeam): TossResult {
  const rng = rngFor(seed, 0, 0, RNG_TAG.toss);
  const winner = rng.next() < 0.5 ? teamA : teamB;
  const loser = winner === teamA ? teamB : teamA;
  return { tossWinnerId: winner.id, battingFirstId: rng.next() < 0.5 ? winner.id : loser.id };
}

export interface SimulatedMatch extends TossResult {
  innings: [InningsState, InningsState];
  balls: [BallFacts[], BallFacts[]];
  result: MatchResult;
}

function playInnings(
  start: InningsState,
  ctx: StepContext,
): { state: InningsState; balls: BallFacts[] } {
  let state = start;
  const balls: BallFacts[] = [];
  while (state.status === 'live') {
    const r = simulateDelivery(state, ctx);
    balls.push(r.ball);
    state = r.state;
  }
  return { state, balls };
}

export function simulateMatch(seed: number, teamA: EngineTeam, teamB: EngineTeam): SimulatedMatch {
  const t = toss(seed, teamA, teamB);
  const [first, second] = t.battingFirstId === teamA.id ? [teamA, teamB] : [teamB, teamA];
  const i1 = playInnings(
    startInnings({ inningsNo: 1, battingTeam: first, bowlingTeam: second, target: null }),
    { seed, battingTeam: first, bowlingTeam: second },
  );
  const i2 = playInnings(
    startInnings({
      inningsNo: 2,
      battingTeam: second,
      bowlingTeam: first,
      target: i1.state.runs + 1,
    }),
    { seed, battingTeam: second, bowlingTeam: first },
  );
  return {
    ...t,
    innings: [i1.state, i2.state],
    balls: [i1.balls, i2.balls],
    result: matchResult(i2.state),
  };
}
