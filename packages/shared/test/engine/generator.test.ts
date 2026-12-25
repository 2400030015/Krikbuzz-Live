import { describe, expect, it } from 'vitest';
import {
  BASE_WEIGHTS,
  RNG_TAG,
  categoryWeights,
  createRng,
  economy,
  generateOutcome,
  hashKeys,
  phaseOf,
  requiredRunRate,
  rngFor,
  strikeRate,
  currentRunRate,
  validateOutcome,
  type InningsState,
  type OutcomeContext,
} from '../../src/engine/index.js';
import { A, B, fresh, scriptedRng, syntheticTeam } from './fixtures.js';

const ctx = (state: InningsState, bowlingTeam = B): OutcomeContext => ({
  state,
  battingTeam: A,
  bowlingTeam,
});
const spinB = syntheticTeam('B', { spin: true });
const spinNoKeeper = syntheticTeam('B', { spin: true, keeper: false });

describe('rng', () => {
  it('is deterministic per key and differs across keys', () => {
    expect(rngFor(1, 2, 3).next()).toBe(rngFor(1, 2, 3).next());
    expect(rngFor(1, 2, 3).next()).not.toBe(rngFor(1, 2, 4).next());
    expect(hashKeys(2 ** 40)).not.toBe(hashKeys(0));
    expect(hashKeys(1)).not.toBe(hashKeys(1, 0));
    expect(RNG_TAG).toEqual({ delivery: 1, bowler: 2, toss: 3 });
  });

  it('produces values in [0,1) with a sane mean', () => {
    const r = createRng(123);
    let sum = 0;
    for (let i = 0; i < 20_000; i++) {
      const v = r.next();
      expect(v >= 0 && v < 1).toBe(true);
      sum += v;
    }
    expect(sum / 20_000).toBeCloseTo(0.5, 1);
  });

  it('int(n) is in range and validates n', () => {
    const r = createRng(9);
    for (let i = 0; i < 1000; i++) expect(r.int(6)).toBeLessThan(6);
    expect(() => r.int(0)).toThrow(RangeError);
    expect(() => r.int(1.5)).toThrow(RangeError);
  });

  it('weighted() follows the weights, never picks zero weights, and validates input', () => {
    const r = createRng(5);
    const counts = { a: 0, b: 0, z: 0 };
    for (let i = 0; i < 30_000; i++)
      counts[
        r.weighted([
          ['z', 0],
          ['a', 1],
          ['b', 3],
        ] as const)
      ]++;
    expect(counts.z).toBe(0);
    expect(counts.b / counts.a).toBeGreaterThan(2.7);
    expect(counts.b / counts.a).toBeLessThan(3.3);
    expect(r.weighted([['only', 2]] as const)).toBe('only');
    expect(() => r.weighted([['x', 0]] as const)).toThrow(RangeError);
  });

  it('rejects negative, fractional and unsafe keys', () => {
    expect(() => hashKeys(-1)).toThrow(RangeError);
    expect(() => hashKeys(1.5)).toThrow(RangeError);
    expect(() => hashKeys(2 ** 53)).toThrow(RangeError);
  });
});

describe('formatters', () => {
  it('handle zero balls and half-up rounding', () => {
    expect(currentRunRate(0, 0)).toBe('0.00');
    expect(currentRunRate(1, 4)).toBe('1.50');
    expect(currentRunRate(7, 8)).toBe('5.25');
    expect(currentRunRate(1, 3)).toBe('2.00');
    expect(strikeRate(1, 8)).toBe('12.50');
    expect(strikeRate(2, 3)).toBe('66.67');
    expect(strikeRate(0, 0)).toBeNull();
    expect(economy(10, 0)).toBeNull();
    expect(economy(31, 24)).toBe('7.75');
  });

  it('RRR is null without a target, with no balls left, or once the target is reached', () => {
    expect(requiredRunRate(null, 50, 30)).toBeNull();
    expect(requiredRunRate(171, 160, 120)).toBeNull();
    expect(requiredRunRate(171, 171, 100)).toBeNull();
    expect(requiredRunRate(171, 0, 0)).toBe('8.55');
  });
});

describe('outcome generator', () => {
  it('phases: powerplay 0–5, middle 6–14, death 15–19', () => {
    expect(phaseOf(0)).toBe('powerplay');
    expect(phaseOf(35)).toBe('powerplay');
    expect(phaseOf(36)).toBe('middle');
    expect(phaseOf(89)).toBe('middle');
    expect(phaseOf(90)).toBe('death');
  });

  it('base weights are exactly the plan §7.4 table (renormalised when picking)', () => {
    expect(BASE_WEIGHTS).toEqual({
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
    });
  });

  it('death overs raise boundaries and wickets relative to middle overs', () => {
    const middle = categoryWeights(ctx({ ...fresh(), legalBalls: 60 }));
    const death = categoryWeights(ctx({ ...fresh(), legalBalls: 100 }));
    expect(death.r6 / death.dot).toBeGreaterThan(middle.r6 / middle.dot);
    expect(death.wicket).toBeGreaterThan(middle.wicket);
  });

  it('a tail (3 or fewer wickets in hand) is more fragile', () => {
    expect(categoryWeights(ctx({ ...fresh(), wickets: 7 })).wicket).toBeGreaterThan(
      categoryWeights(ctx(fresh())).wicket,
    );
  });

  it('required rate > 10 raises risk; < 6 lowers it; 6–10 is neutral', () => {
    const neutral = categoryWeights(ctx({ ...fresh(160), runs: 80, legalBalls: 60 })).wicket;
    const high = categoryWeights(ctx({ ...fresh(160), runs: 40, legalBalls: 60 })).wicket;
    const low = categoryWeights(ctx({ ...fresh(160), runs: 130, legalBalls: 60 })).wicket;
    expect(high).toBeGreaterThan(neutral);
    expect(low).toBeLessThan(neutral);
  });

  it('a free hit keeps only the run-out share of wickets', () => {
    const normal = categoryWeights(ctx(fresh()));
    const freeHit = categoryWeights(ctx({ ...fresh(), freeHitPending: true }));
    expect(freeHit.wicket).toBeCloseTo(normal.wicket * 0.1, 9);
  });

  it('rejects an unknown striker or bowler', () => {
    expect(() => categoryWeights(ctx({ ...fresh(), strikerId: 'X1' }))).toThrow(
      /UNKNOWN_PLAYER|not in team/,
    );
    expect(() => categoryWeights(ctx({ ...fresh(), currentBowlerId: null }))).toThrow(
      /not in team/,
    );
  });

  it.each([
    ['dot', { runsBat: 0, extraType: 'none' }],
    ['r1', { runsBat: 1 }],
    ['r2', { runsBat: 2 }],
    ['r3', { runsBat: 3 }],
    ['r4', { runsBat: 4 }],
    ['r6', { runsBat: 6 }],
  ])('category %s maps to the right runs', (cat, expected) => {
    expect(generateOutcome(ctx(fresh()), scriptedRng({ picks: [cat] }))).toMatchObject({
      ...expected,
      wicket: null,
    });
  });

  it('wides: 1, 2 or 5 runs; a spinner can stump off a 1-run wide', () => {
    expect(generateOutcome(ctx(fresh()), scriptedRng({ picks: ['wide', 5] }))).toMatchObject({
      extraType: 'wide',
      extraRuns: 5,
      wicket: null,
    });
    const st = generateOutcome(ctx(fresh(), spinB), scriptedRng({ picks: ['wide'], next: [0.01] }));
    expect(st).toMatchObject({
      extraType: 'wide',
      extraRuns: 1,
      wicket: { kind: 'stumped', fielderId: 'B5' },
    });
    expect(
      generateOutcome(ctx(fresh(), spinB), scriptedRng({ picks: ['wide', 2], next: [0.5] })),
    ).toMatchObject({ extraRuns: 2, wicket: null });
    // No stumping on a free hit or without a keeper (no next() consumed).
    expect(
      generateOutcome(
        ctx({ ...fresh(), freeHitPending: true }, spinB),
        scriptedRng({ picks: ['wide', 1] }),
      ).wicket,
    ).toBeNull();
    expect(
      generateOutcome(ctx(fresh(), spinNoKeeper), scriptedRng({ picks: ['wide', 1] })).wicket,
    ).toBeNull();
  });

  it('no-balls, byes and leg-byes', () => {
    expect(generateOutcome(ctx(fresh()), scriptedRng({ picks: ['no_ball', 6] }))).toEqual({
      runsBat: 6,
      extraType: 'no_ball',
      extraRuns: 1,
      wicket: null,
    });
    expect(generateOutcome(ctx(fresh()), scriptedRng({ picks: ['bye', 3] }))).toMatchObject({
      extraType: 'bye',
      extraRuns: 3,
    });
    expect(generateOutcome(ctx(fresh()), scriptedRng({ picks: ['leg_bye', 2] }))).toMatchObject({
      extraType: 'leg_bye',
      extraRuns: 2,
    });
  });

  it('wickets: caught names a fielder, bowled/lbw none, run out either end, stumped only for spin', () => {
    const g = (picks: unknown[], next: number[] = [], team = B, state = fresh()) =>
      generateOutcome(ctx(state, team), scriptedRng({ picks, next }));
    expect(g(['wicket', 'caught', 'B5']).wicket).toEqual({
      kind: 'caught',
      dismissed: 'striker',
      fielderId: 'B5',
    });
    expect(g(['wicket', 'bowled']).wicket).toEqual({
      kind: 'bowled',
      dismissed: 'striker',
      fielderId: null,
    });
    expect(g(['wicket', 'lbw']).wicket?.fielderId).toBeNull();
    expect(g(['wicket', 'run_out', 'B2'], [0.7]).wicket).toEqual({
      kind: 'run_out',
      dismissed: 'non_striker',
      fielderId: 'B2',
    });
    expect(g(['wicket', 'run_out', 'B2'], [0.2]).wicket?.dismissed).toBe('striker');
    expect(g(['wicket', 'stumped'], [], spinB).wicket).toEqual({
      kind: 'stumped',
      dismissed: 'striker',
      fielderId: 'B5',
    });
    expect(() => g(['wicket', 'stumped'])).toThrow(/not offered/); // pace bowler: no stumping
    expect(() => g(['wicket', 'stumped'], [], spinNoKeeper)).toThrow(/not offered/);
    // Free hit: the only wicket is a run out (no kind pick consumed).
    expect(g(['wicket', 'B4'], [0.1], B, { ...fresh(), freeHitPending: true }).wicket?.kind).toBe(
      'run_out',
    );
  });

  it('every generated outcome is valid over many deliveries', () => {
    const states = [
      fresh(),
      { ...fresh(), freeHitPending: true },
      { ...fresh(150), runs: 20, legalBalls: 90, wickets: 8 },
    ];
    for (const team of [B, spinB, spinNoKeeper]) {
      for (const s of states) {
        const rng = rngFor(77, s.legalBalls, s.wickets);
        for (let i = 0; i < 3000; i++) {
          expect(() => {
            validateOutcome(generateOutcome(ctx(s, team), rng), s.freeHitPending);
          }).not.toThrow();
        }
      }
    }
  }, 60_000);
});
