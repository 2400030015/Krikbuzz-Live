import { SEED_TEAMS } from '../../src/seed-teams.js';
import { applyDelivery, startInnings } from '../../src/engine/index.js';
import type {
  DeliveryOutcome,
  EnginePlayer,
  EngineTeam,
  InningsState,
  Rng,
  WicketKind,
} from '../../src/engine/index.js';

/** Engine view of a seed team; ids are "<code>-<order>". */
export function seedEngineTeam(index: number): EngineTeam {
  const t = SEED_TEAMS[index];
  if (t === undefined) throw new Error(`no seed team ${String(index)}`);
  return {
    id: t.shortCode,
    players: t.players.map((p, i): EnginePlayer => ({
      id: `${t.shortCode}-${String(i + 1)}`,
      battingOrder: i + 1,
      batSkill: p.batSkill,
      bowlSkill: p.bowlSkill,
      bowlType: p.bowlType,
      isKeeper: p.role === 'wk',
    })),
  };
}

/** A minimal synthetic team: orders 1–11, players 7–11 bowl (5 bowlers), 5 is keeper. */
export function syntheticTeam(
  id: string,
  opts: { bowlers?: number; spin?: boolean; keeper?: boolean } = {},
): EngineTeam {
  const bowlers = opts.bowlers ?? 5;
  return {
    id,
    players: Array.from({ length: 11 }, (_, i): EnginePlayer => {
      const order = i + 1;
      const bowls = order > 11 - bowlers;
      return {
        id: `${id}${String(order)}`,
        battingOrder: order,
        batSkill: 60,
        bowlSkill: bowls ? 60 : 0,
        bowlType: bowls ? (opts.spin === true ? 'spin' : 'pace') : null,
        isKeeper: (opts.keeper ?? true) && order === 5,
      };
    }),
  };
}

export const A = syntheticTeam('A');
export const B = syntheticTeam('B');

export const dot: DeliveryOutcome = { runsBat: 0, extraType: 'none', extraRuns: 0, wicket: null };
export const run = (n: number): DeliveryOutcome => ({ ...dot, runsBat: n });
/** Wide with k runs taken (extraRuns = 1 + k). */
export const wide = (k = 0): DeliveryOutcome => ({ ...dot, extraType: 'wide', extraRuns: 1 + k });
export const noBall = (b = 0): DeliveryOutcome => ({
  ...dot,
  runsBat: b,
  extraType: 'no_ball',
  extraRuns: 1,
});
export const bye = (k: number): DeliveryOutcome => ({ ...dot, extraType: 'bye', extraRuns: k });
export const legBye = (k: number): DeliveryOutcome => ({
  ...dot,
  extraType: 'leg_bye',
  extraRuns: k,
});
export const out = (
  kind: WicketKind,
  opts: {
    dismissed?: 'striker' | 'non_striker';
    fielderId?: string | null;
    base?: DeliveryOutcome;
  } = {},
): DeliveryOutcome => ({
  ...(opts.base ?? dot),
  wicket: {
    kind,
    dismissed: opts.dismissed ?? 'striker',
    fielderId:
      opts.fielderId !== undefined
        ? opts.fielderId
        : kind === 'caught' || kind === 'run_out'
          ? 'B3'
          : kind === 'stumped'
            ? 'B5'
            : null,
  },
});

/** Innings 1 (or 2 with a target): A bats (A1 on strike, A2 off), B11 bowling. */
export function fresh(target: number | null = null): InningsState {
  const s = startInnings({
    inningsNo: target === null ? 1 : 2,
    battingTeam: A,
    bowlingTeam: B,
    target,
  });
  return { ...s, currentBowlerId: 'B11' };
}

/** Applies outcomes in order, switching bowler at each over end (B11, B10, B11, ...). */
export function play(state: InningsState, ...outcomes: DeliveryOutcome[]): InningsState {
  let s = state;
  for (const o of outcomes) {
    if (s.currentBowlerId === null) {
      s = { ...s, currentBowlerId: s.previousOverBowlerId === 'B11' ? 'B10' : 'B11' };
    }
    s = applyDelivery(s, o).state;
  }
  return s;
}

export const times = (n: number, o: DeliveryOutcome): DeliveryOutcome[] =>
  Array.from({ length: n }, () => o);

/** An Rng that replays scripted values: next() pops numbers; weighted() pops the value to pick. */
export function scriptedRng(script: { next?: number[]; picks?: unknown[] }): Rng {
  const nexts = [...(script.next ?? [])];
  const picks = [...(script.picks ?? [])];
  return {
    next: () => {
      const v = nexts.shift();
      if (v === undefined) throw new Error('scriptedRng: next() exhausted');
      return v;
    },
    int: (n) => n - 1,
    weighted: <T>(items: readonly (readonly [T, number])[]): T => {
      const want = picks.shift();
      const hit = items.find(([v, w]) => v === want && w > 0);
      if (hit === undefined) throw new Error(`scriptedRng: ${String(want)} not offered`);
      return hit[0];
    },
  };
}
