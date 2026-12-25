import { describe, expect, it } from 'vitest';
import {
  EngineError,
  MAX_LEGAL_BALLS,
  ensureBowler,
  rebuildInnings,
  simulateDelivery,
  simulateMatch,
  startInnings,
  toss,
  type BallFacts,
  type InningsState,
  type SimulatedMatch,
} from '../../src/engine/index.js';
import { seedEngineTeam } from './fixtures.js';

const pairs: [number, number][] = [
  [0, 1],
  [2, 3],
  [0, 2],
  [1, 3],
  [0, 3],
  [1, 2],
];
const matchFor = (seed: number): SimulatedMatch => {
  const [a, b] = pairs[seed % pairs.length] as [number, number];
  return simulateMatch((seed * 2654435761) % 2 ** 48, seedEngineTeam(a), seedEngineTeam(b));
};

function checkInvariants(m: SimulatedMatch): void {
  for (const i of [0, 1] as const) {
    const s: InningsState = m.innings[i];
    const balls: BallFacts[] = m.balls[i];
    const sum = (f: (b: BallFacts) => number) => balls.reduce((acc, b) => acc + f(b), 0);
    const bat = Object.values(s.batting);
    const bowl = Object.values(s.bowling);
    expect(s.runs).toBe(sum((b) => b.totalRuns));
    expect(bat.reduce((a, b) => a + b.runs, 0)).toBe(sum((b) => b.runsBat));
    expect(bowl.reduce((a, b) => a + b.runsConceded, 0) + s.byes + s.legByes).toBe(s.runs);
    expect(s.runs).toBe(
      bat.reduce((a, b) => a + b.runs, 0) + s.wides + s.noBalls + s.byes + s.legByes,
    );
    expect(s.wickets).toBeLessThanOrEqual(10);
    expect(s.wickets).toBe(sum((b) => (b.isWicket ? 1 : 0)));
    expect(s.legalBalls).toBeLessThanOrEqual(MAX_LEGAL_BALLS);
    expect(s.legalBalls).toBe(sum((b) => (b.isLegal ? 1 : 0)));
    expect(bowl.reduce((a, b) => a + b.wickets, 0)).toBe(sum((b) => (b.bowlerCredited ? 1 : 0)));
    for (const b of bowl) expect(b.legalBalls).toBeLessThanOrEqual(24);
    // No bowler bowls consecutive overs.
    const overBowler = new Map<number, string>();
    for (const b of balls) overBowler.set(b.overIndex, b.bowlerId);
    for (const [over, id] of overBowler)
      if (over > 0) expect(overBowler.get(over - 1)).not.toBe(id);
    // Free hits only allow run outs.
    for (const b of balls) if (b.isFreeHit && b.isWicket) expect(b.wicketKind).toBe('run_out');
    expect(balls.at(-1)?.teamRunsAfter ?? 0).toBe(s.runs);
    expect(s.status).toBe('completed');
  }
  expect(m.innings[1].target).toBe(m.innings[0].runs + 1);
}

describe('whole matches', () => {
  it('are deterministic in the seed', () => {
    expect(JSON.stringify(matchFor(11))).toBe(JSON.stringify(matchFor(11)));
    expect(JSON.stringify(matchFor(11))).not.toBe(JSON.stringify(matchFor(12)));
  });

  it('toss covers both winners and both decisions', () => {
    const a = seedEngineTeam(0);
    const b = seedEngineTeam(1);
    const seen = new Set<string>();
    for (let s = 0; s < 64; s++) {
      const t = toss(s, a, b);
      seen.add(`${t.tossWinnerId}:${t.battingFirstId === t.tossWinnerId ? 'bat' : 'bowl'}`);
    }
    expect(seen.size).toBe(4);
  });

  it('ensureBowler is a no-op mid-over or after the innings', () => {
    const m = matchFor(3);
    const ctx = { seed: 3, battingTeam: seedEngineTeam(0), bowlingTeam: seedEngineTeam(1) };
    expect(ensureBowler(m.innings[0], ctx)).toBe(m.innings[0]);
  });

  it('simulateDelivery is reproducible from state alone (restart safety)', () => {
    const a = seedEngineTeam(0);
    const b = seedEngineTeam(1);
    const m = simulateMatch(99, a, b);
    const [bat, bowl] = m.battingFirstId === a.id ? [a, b] : [b, a];
    const ctx = { seed: 99, battingTeam: bat, bowlingTeam: bowl };
    const mid = rebuildInnings(
      { inningsNo: 1, battingTeam: bat, bowlingTeam: bowl, target: null },
      m.balls[0].slice(0, 40),
    );
    expect(simulateDelivery(mid, ctx).ball).toEqual(m.balls[0][40]);
  });

  it('simulateDelivery can force a category (admin simulate)', () => {
    const a = seedEngineTeam(0);
    const b = seedEngineTeam(1);
    const ctx = { seed: 7, battingTeam: a, bowlingTeam: b };
    const s = startInnings({ inningsNo: 1, battingTeam: a, bowlingTeam: b, target: null });
    expect(simulateDelivery(s, ctx, 'r6').ball.runsBat).toBe(6);
    expect(simulateDelivery(s, ctx, 'wicket').ball.isWicket).toBe(true);
    expect(simulateDelivery(s, ctx, 'wide').ball.extraType).toBe('wide');
  });

  it('rebuild detects a tampered stored ball', () => {
    const a = seedEngineTeam(0);
    const b = seedEngineTeam(1);
    const m = simulateMatch(5, a, b);
    const [bat, bowl] = m.battingFirstId === a.id ? [a, b] : [b, a];
    const balls = m.balls[0].map((x, i) =>
      i === 10 ? { ...x, teamRunsAfter: x.teamRunsAfter + 1 } : x,
    );
    expect(() =>
      rebuildInnings({ inningsNo: 1, battingTeam: bat, bowlingTeam: bowl, target: null }, balls),
    ).toThrow(EngineError);
    expect(() =>
      rebuildInnings({ inningsNo: 1, battingTeam: bat, bowlingTeam: bowl, target: null }, balls),
    ).toThrow(/teamRunsAfter/);
  });

  it('calibration over 1,000 matches: first-innings mean 150–185 runs and 6–8 wickets', () => {
    let runs = 0;
    let wickets = 0;
    let ties = 0;
    for (let s = 1; s <= 1000; s++) {
      const m = matchFor(s);
      runs += m.innings[0].runs;
      wickets += m.innings[0].wickets;
      if (m.result.kind === 'tie') ties++;
    }
    expect(runs / 1000).toBeGreaterThanOrEqual(150);
    expect(runs / 1000).toBeLessThanOrEqual(185);
    expect(wickets / 1000).toBeGreaterThanOrEqual(6);
    expect(wickets / 1000).toBeLessThanOrEqual(8);
    expect(ties).toBeLessThan(50);
  }, 60_000);

  it('E-24 property test over 10,000 matches: invariants hold and projections equal a rebuild from balls', () => {
    for (let s = 1; s <= 10_000; s++) {
      const m = matchFor(s + 100_000);
      checkInvariants(m);
      const [a, b] = pairs[(s + 100_000) % pairs.length] as [number, number];
      const teamA = seedEngineTeam(a);
      const teamB = seedEngineTeam(b);
      const [first, second] = m.battingFirstId === teamA.id ? [teamA, teamB] : [teamB, teamA];
      const r1 = rebuildInnings(
        { inningsNo: 1, battingTeam: first, bowlingTeam: second, target: null },
        m.balls[0],
      );
      const r2 = rebuildInnings(
        { inningsNo: 2, battingTeam: second, bowlingTeam: first, target: m.innings[0].runs + 1 },
        m.balls[1],
      );
      expect(r1).toEqual(m.innings[0]);
      expect(r2).toEqual(m.innings[1]);
    }
  }, 600_000);
});
