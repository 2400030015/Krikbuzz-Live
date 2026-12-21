/**
 * Outcome generator (plan §7.4). Base distribution for middle overs and an average
 * match-up, adjusted by phase, skill, wickets in hand, required rate and free hit, then
 * renormalised by the weighted pick. Produces only facts in DeliveryOutcome.
 */
import type { Rng } from './rng.js';
import {
  BALLS_PER_OVER,
  EngineError,
  MAX_LEGAL_BALLS,
  MAX_WICKETS,
  type DeliveryOutcome,
  type EnginePlayer,
  type EngineTeam,
  type InningsState,
  type WicketKind,
} from './types.js';

export type OutcomeCategory =
  'dot' | 'r1' | 'r2' | 'r3' | 'r4' | 'r6' | 'wicket' | 'wide' | 'no_ball' | 'bye' | 'leg_bye';

/** Base percentages (plan §7.4 table). */
export const BASE_WEIGHTS: Readonly<Record<OutcomeCategory, number>> = {
  dot: 36,
  r1: 32,
  r2: 8,
  r3: 1,
  r4: 11,
  r6: 4.5,
  wicket: 4.5,
  wide: 2.5,
  no_ball: 0.6,
  bye: 0.4,
  leg_bye: 1,
};

export type Phase = 'powerplay' | 'middle' | 'death';

export function phaseOf(legalBalls: number): Phase {
  const over = Math.floor(legalBalls / BALLS_PER_OVER);
  return over <= 5 ? 'powerplay' : over <= 14 ? 'middle' : 'death';
}

export interface OutcomeContext {
  state: InningsState;
  battingTeam: EngineTeam;
  bowlingTeam: EngineTeam;
}

function player(team: EngineTeam, id: string | null): EnginePlayer {
  const p = id === null ? undefined : team.players.find((x) => x.id === id);
  if (p === undefined)
    throw new EngineError('UNKNOWN_PLAYER', `player ${String(id)} is not in team ${team.id}`);
  return p;
}

/** Category weights for this delivery, before normalisation. */
export function categoryWeights(ctx: OutcomeContext): Record<OutcomeCategory, number> {
  const { state } = ctx;
  const batter = player(ctx.battingTeam, state.strikerId);
  const bowler = player(ctx.bowlingTeam, state.currentBowlerId);
  const w: Record<OutcomeCategory, number> = { ...BASE_WEIGHTS };
  const scale = (cats: readonly OutcomeCategory[], f: number) => {
    for (const c of cats) w[c] *= f;
  };

  const phase = phaseOf(state.legalBalls);
  if (phase === 'powerplay') {
    scale(['r4'], 1.2);
    scale(['r6'], 1.05);
    scale(['wicket'], 1.0);
  } else if (phase === 'middle') {
    scale(['r1'], 1.1);
    scale(['r4', 'r6'], 0.85);
    scale(['wicket'], 1.05);
  } else {
    scale(['r4'], 1.3);
    scale(['r6'], 1.6);
    scale(['wicket'], 1.9);
    scale(['dot'], 0.85);
  }

  // Match-up: +1 = batter far stronger than bowler, −1 = the reverse.
  const m = (batter.batSkill - bowler.bowlSkill) / 100;
  scale(['r4', 'r6'], 1 + 0.6 * m);
  scale(['wicket'], 1 - 0.6 * m);
  scale(['dot'], 1 - 0.25 * m);

  if (MAX_WICKETS - state.wickets <= 3) {
    scale(['r4', 'r6'], 0.85);
    scale(['wicket'], 1.15);
  }

  if (state.target !== null) {
    const ballsLeft = MAX_LEGAL_BALLS - state.legalBalls;
    const rrr = ((state.target - state.runs) * BALLS_PER_OVER) / ballsLeft;
    if (rrr > 10) {
      scale(['r4', 'r6'], 1.25);
      scale(['wicket'], 1.3);
      scale(['dot'], 0.9);
    } else if (rrr < 6) {
      scale(['r4', 'r6'], 0.85);
      scale(['wicket'], 0.8);
    }
  }

  if (state.freeHitPending) {
    scale(['wicket'], 0.1); // only the run-out share remains possible
    scale(['r6'], 1.4);
  }
  return w;
}

const FIELD_WICKETS: readonly (readonly [WicketKind, number])[] = [
  ['caught', 55],
  ['bowled', 18],
  ['lbw', 12],
  ['run_out', 10],
  ['stumped', 5],
];

function keeperOf(team: EngineTeam): EnginePlayer | undefined {
  return team.players.find((p) => p.isKeeper);
}

function wicketOutcome(ctx: OutcomeContext, bowler: EnginePlayer, rng: Rng): DeliveryOutcome {
  const keeper = keeperOf(ctx.bowlingTeam);
  const stumpingPossible = bowler.bowlType === 'spin' && keeper !== undefined;
  const kind: WicketKind = ctx.state.freeHitPending
    ? 'run_out'
    : rng.weighted(FIELD_WICKETS.filter(([k]) => k !== 'stumped' || stumpingPossible));
  const fielders = ctx.bowlingTeam.players;
  let fielderId: string | null = null;
  let dismissed: 'striker' | 'non_striker' = 'striker';
  if (kind === 'caught') {
    fielderId = rng.weighted(fielders.map((p) => [p.id, p.isKeeper ? 3 : 1] as const));
  } else if (kind === 'run_out') {
    fielderId = rng.weighted(
      fielders.filter((p) => p.id !== bowler.id).map((p) => [p.id, 1] as const),
    );
    dismissed = rng.next() < 0.5 ? 'striker' : 'non_striker';
  } else if (kind === 'stumped') {
    fielderId = (keeper as EnginePlayer).id;
  }
  return { runsBat: 0, extraType: 'none', extraRuns: 0, wicket: { kind, dismissed, fielderId } };
}

/**
 * Generates one delivery's facts. `force` fixes the category (admin `simulate`); the
 * details (fielder, wide runs, …) still come from the same keyed RNG.
 */
export function generateOutcome(
  ctx: OutcomeContext,
  rng: Rng,
  force?: OutcomeCategory,
): DeliveryOutcome {
  const category =
    force ?? rng.weighted(Object.entries(categoryWeights(ctx)) as [OutcomeCategory, number][]);
  const none = (runsBat: number): DeliveryOutcome => ({
    runsBat,
    extraType: 'none',
    extraRuns: 0,
    wicket: null,
  });
  switch (category) {
    case 'dot':
      return none(0);
    case 'r1':
      return none(1);
    case 'r2':
      return none(2);
    case 'r3':
      return none(3);
    case 'r4':
      return none(4);
    case 'r6':
      return none(6);
    case 'wicket':
      return wicketOutcome(ctx, player(ctx.bowlingTeam, ctx.state.currentBowlerId), rng);
    case 'wide': {
      const bowler = player(ctx.bowlingTeam, ctx.state.currentBowlerId);
      const keeper = keeperOf(ctx.bowlingTeam);
      if (
        bowler.bowlType === 'spin' &&
        keeper !== undefined &&
        !ctx.state.freeHitPending &&
        rng.next() < 0.04
      ) {
        return {
          runsBat: 0,
          extraType: 'wide',
          extraRuns: 1,
          wicket: { kind: 'stumped', dismissed: 'striker', fielderId: keeper.id },
        };
      }
      const extraRuns = rng.weighted([
        [1, 90],
        [2, 5],
        [5, 5],
      ] as const);
      return { runsBat: 0, extraType: 'wide', extraRuns, wicket: null };
    }
    case 'no_ball': {
      const runsBat = rng.weighted([
        [0, 40],
        [1, 30],
        [2, 8],
        [4, 15],
        [6, 7],
      ] as const);
      return { runsBat, extraType: 'no_ball', extraRuns: 1, wicket: null };
    }
    case 'bye':
      return {
        runsBat: 0,
        extraType: 'bye',
        extraRuns: rng.weighted([
          [1, 55],
          [2, 20],
          [3, 5],
          [4, 20],
        ] as const),
        wicket: null,
      };
    case 'leg_bye':
      return {
        runsBat: 0,
        extraType: 'leg_bye',
        extraRuns: rng.weighted([
          [1, 80],
          [2, 20],
        ] as const),
        wicket: null,
      };
  }
}
