import { describe, expect, it } from 'vitest';
import {
  EngineError,
  applyDelivery,
  canCompleteOvers,
  currentRunRate,
  formatOvers,
  matchResult,
  requiredRunRate,
  ballsRemaining,
  runsRequired,
  resultText,
  selectNextBowler,
  startInnings,
  type InningsState,
} from '../../src/engine/index.js';
import {
  A,
  B,
  bye,
  dot,
  fresh,
  legBye,
  noBall,
  out,
  play,
  run,
  scriptedRng,
  syntheticTeam,
  times,
  wide,
} from './fixtures.js';

const engineError = (code: string): unknown =>
  expect.objectContaining({ name: 'EngineError', code });

describe('plan §7.6 engine cases', () => {
  it('E-01 dot: legal 1, striker balls 1, striker keeps strike', () => {
    const r = applyDelivery(fresh(), dot);
    expect(r.state.legalBalls).toBe(1);
    expect(r.state.batting.A1?.balls).toBe(1);
    expect(r.state.batting.A1?.dots).toBe(1);
    expect(r.state.strikerId).toBe('A1');
    expect(r.ball).toMatchObject({
      overIndex: 0,
      ballInOver: 1,
      deliveryInOver: 1,
      isLegal: true,
      outcomeCode: '0',
    });
  });

  it('E-02 single: team 1, non-striker on strike', () => {
    const s = play(fresh(), run(1));
    expect(s.runs).toBe(1);
    expect(s.strikerId).toBe('A2');
  });

  it('E-03 three runs: strike swaps', () => {
    expect(play(fresh(), run(3)).strikerId).toBe('A2');
  });

  it('E-04 single off the 6th legal ball: A faces the next over', () => {
    const s = play(fresh(), ...times(5, dot), run(1));
    expect(s.legalBalls).toBe(6);
    expect(s.strikerId).toBe('A1');
    expect(s.currentBowlerId).toBeNull();
    expect(s.previousOverBowlerId).toBe('B11');
  });

  it('E-05 dot off the 6th legal ball: B faces the next over', () => {
    expect(play(fresh(), ...times(6, dot)).strikerId).toBe('A2');
  });

  it('E-06 wide at 0.2: legal stays 2, +1 team and bowler, ball_in_over 3', () => {
    const r = applyDelivery(play(fresh(), dot, dot), wide());
    expect(r.state.legalBalls).toBe(2);
    expect(r.state.runs).toBe(1);
    expect(r.state.bowling.B11?.runsConceded).toBe(1);
    expect(r.state.bowling.B11?.wides).toBe(1);
    expect(r.state.wides).toBe(1);
    expect(r.state.batting.A1?.balls).toBe(2);
    expect(r.ball).toMatchObject({
      ballInOver: 3,
      deliveryInOver: 3,
      isLegal: false,
      outcomeCode: 'WD',
    });
  });

  it('E-07 wide + 1 run: team +2, strike swaps', () => {
    const r = applyDelivery(play(fresh(), dot, dot), wide(1));
    expect(r.state.runs).toBe(2);
    expect(r.state.strikerId).toBe('A2');
    expect(r.ball.outcomeCode).toBe('WD+1');
  });

  it('E-08 no-ball + 4: team +5, batter +4 and a ball, legal stays 2, free hit pending', () => {
    const r = applyDelivery(play(fresh(), dot, dot), noBall(4));
    expect(r.state.runs).toBe(5);
    expect(r.state.batting.A1).toMatchObject({ runs: 4, balls: 3, fours: 1 });
    expect(r.state.legalBalls).toBe(2);
    expect(r.state.freeHitPending).toBe(true);
    expect(r.state.noBalls).toBe(1);
    expect(r.state.bowling.B11).toMatchObject({ runsConceded: 5, noBalls: 1, fours: 1 });
    expect(r.ball).toMatchObject({ isFreeHit: false, outcomeCode: 'NB+4' });
  });

  it('E-09 free hit pending + wide: still pending', () => {
    const r = applyDelivery(play(fresh(), noBall()), wide());
    expect(r.ball.isFreeHit).toBe(true);
    expect(r.state.freeHitPending).toBe(true);
  });

  it('E-10 free hit pending + no-ball: still pending', () => {
    expect(play(fresh(), noBall(), noBall(1)).freeHitPending).toBe(true);
  });

  it('E-11 free hit pending + legal dot: cleared', () => {
    const r = applyDelivery(play(fresh(), noBall()), dot);
    expect(r.ball.isFreeHit).toBe(true);
    expect(r.state.freeHitPending).toBe(false);
  });

  it('E-12 free hit + forced "bowled": rejected, run out allowed', () => {
    const s = play(fresh(), noBall());
    expect(() => applyDelivery(s, out('bowled'))).toThrow(engineError('FREE_HIT_DISMISSAL'));
    expect(applyDelivery(s, out('run_out')).state.wickets).toBe(1);
  });

  it('E-13 leg-bye 1: team +1, bowler concedes 0, batter faces a ball, strike swaps', () => {
    const r = applyDelivery(play(fresh(), dot, dot), legBye(1));
    expect(r.state.runs).toBe(1);
    expect(r.state.bowling.B11).toMatchObject({ runsConceded: 0, dots: 3, legalBalls: 3 });
    expect(r.state.batting.A1).toMatchObject({ balls: 3, runs: 0 });
    expect(r.state.legByes).toBe(1);
    expect(r.state.strikerId).toBe('A2');
    expect(r.ball.outcomeCode).toBe('LB1');
  });

  it('E-14 caught: wickets +1, bowler credited, new batter on strike', () => {
    const r = applyDelivery(play(fresh(), dot, dot), out('caught'));
    expect(r.state.wickets).toBe(1);
    expect(r.state.bowling.B11?.wickets).toBe(1);
    expect(r.state.strikerId).toBe('A3');
    expect(r.state.nonStrikerId).toBe('A2');
    expect(r.state.batting.A1).toMatchObject({
      isOut: true,
      dismissalKind: 'caught',
      dismissedByBowlerId: 'B11',
      outAtDelivery: 3,
    });
    expect(r.state.batting.A3?.position).toBe(3);
    expect(r.state.nextBattingOrder).toBe(4);
    expect(r.ball).toMatchObject({
      isWicket: true,
      dismissedId: 'A1',
      fielderId: 'B3',
      bowlerCredited: true,
      outcomeCode: 'W:caught',
    });
    expect(r.delta.batters.map((b) => b.playerId)).toEqual(['A1', 'A3']);
  });

  it('E-15 run out non-striker: wickets +1, bowler not credited, new batter at the non-striker end', () => {
    const r = applyDelivery(play(fresh(), dot, dot), out('run_out', { dismissed: 'non_striker' }));
    expect(r.state.wickets).toBe(1);
    expect(r.state.bowling.B11?.wickets).toBe(0);
    expect(r.state.strikerId).toBe('A1');
    expect(r.state.nonStrikerId).toBe('A3');
    expect(r.state.batting.A2).toMatchObject({
      isOut: true,
      dismissalKind: 'run_out',
      dismissedByBowlerId: null,
    });
    expect(r.state.batting.A1?.balls).toBe(3);
    expect(r.ball).toMatchObject({
      bowlerCredited: false,
      dismissedId: 'A2',
      outcomeCode: 'RO:ns',
    });
    expect(r.delta.batters.map((b) => b.playerId)).toEqual(['A1', 'A2', 'A3']);
  });

  it('E-16 ninth wicket down, another wicket: innings ends all_out', () => {
    const s = play(fresh(), ...times(9, out('bowled')));
    expect(s.wickets).toBe(9);
    const r = applyDelivery(s, out('lbw'));
    expect(r.inningsEnded).toBe(true);
    expect(r.state).toMatchObject({
      status: 'completed',
      endReason: 'all_out',
      wickets: 10,
      currentBowlerId: null,
    });
    // The dismissed striker's end stays empty; the survivor is the one not-out batter.
    expect(r.state.strikerId).toBeNull();
    const notOut = Object.values(r.state.batting).filter((b) => !b.isOut);
    expect(notOut.map((b) => b.playerId)).toEqual([r.state.nonStrikerId]);
    expect(Object.keys(r.state.batting)).toHaveLength(11);
    expect(r.delta.batters).toHaveLength(1);
  });

  it('E-17 legal ball at 19.5: innings ends overs', () => {
    const s = play(fresh(), ...times(119, dot));
    expect(formatOvers(s.legalBalls)).toBe('19.5');
    const r = applyDelivery(s, run(2));
    expect(r.state).toMatchObject({ status: 'completed', endReason: 'overs', legalBalls: 120 });
    expect(r.overCompleted).toBe(true);
    expect(() => applyDelivery(r.state, dot)).toThrow(engineError('INNINGS_OVER'));
  });

  it('E-18 needs 3 at 17.2, six: innings ends target, chasing side wins by 10 − wickets', () => {
    // 104 legal balls (17.2) with two wickets, then 168 runs on the board.
    let s = play(fresh(171), ...times(102, dot), out('caught'), out('bowled'));
    s = { ...s, runs: 168 };
    expect(formatOvers(s.legalBalls)).toBe('17.2');
    const r = applyDelivery(s, run(6));
    expect(r.state).toMatchObject({ status: 'completed', endReason: 'target', runs: 174 });
    expect(matchResult(r.state)).toEqual({ kind: 'wickets', winnerTeamId: 'A', margin: 8 });
  });

  const ended = (runs: number, wickets: number): InningsState => ({
    ...fresh(171),
    runs,
    wickets,
    status: 'completed',
    endReason: 'overs',
  });

  it('E-19 target 171, ends 169/8: team batting first wins by 1 run', () => {
    const r = matchResult(ended(169, 8));
    expect(r).toEqual({ kind: 'runs', winnerTeamId: 'B', margin: 1 });
    expect(resultText(r, (id) => `Team ${id}`)).toBe('Team B won by 1 run');
  });

  it('E-20 target 171, ends 170/9: Match tied', () => {
    const r = matchResult(ended(170, 9));
    expect(r).toEqual({ kind: 'tie', winnerTeamId: null, margin: null });
    expect(resultText(r, (id) => id)).toBe('Match tied');
  });

  it('E-21 six consecutive wides: over not complete, over runs 6', () => {
    let s = fresh();
    for (let i = 0; i < 6; i++) {
      const r = applyDelivery(s, wide());
      expect(r.overCompleted).toBe(false);
      expect(r.ball).toMatchObject({ ballInOver: 1, deliveryInOver: i + 1 });
      s = r.state;
    }
    expect(s).toMatchObject({ legalBalls: 0, overConceded: 6, runs: 6, currentBowlerId: 'B11' });
  });

  it('E-22 a bowler with 4 overs or who bowled the previous over is never selected', () => {
    // B7..B11 bowl. B11 just bowled; B10 has 4 overs. Only B7, B8, B9 are eligible.
    const base = fresh();
    const s: InningsState = {
      ...base,
      legalBalls: 30,
      currentBowlerId: null,
      previousOverBowlerId: 'B11',
      bowling: {
        B10: { ...emptyBowler('B10'), legalBalls: 24 },
        B11: { ...emptyBowler('B11'), legalBalls: 6 },
      },
    };
    const seen = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      seen.add(selectNextBowler(s, B, scripted(seed)).currentBowlerId ?? '');
    }
    expect([...seen].sort()).toEqual(['B7', 'B8', 'B9']);
  });

  it('E-23 reference example: target 171, 118/3 after 82 legal balls', () => {
    expect(formatOvers(82)).toBe('13.4');
    expect(currentRunRate(118, 82)).toBe('8.63');
    expect(ballsRemaining(82)).toBe(38);
    expect(runsRequired(171, 118)).toBe(53);
    expect(requiredRunRate(171, 118, 82)).toBe('8.37');
  });
});

function emptyBowler(playerId: string) {
  return {
    playerId,
    legalBalls: 0,
    runsConceded: 0,
    wickets: 0,
    wides: 0,
    noBalls: 0,
    dots: 0,
    maidens: 0,
    fours: 0,
    sixes: 0,
  };
}

/** A deterministic, varied Rng for selection tests. */
function scripted(seed: number) {
  let x = seed + 1;
  const next = () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    weighted: <T>(items: readonly (readonly [T, number])[]): T => {
      const live = items.filter(([, w]) => w > 0);
      return (live[Math.floor(next() * live.length)] ?? live[0])?.[0] as T;
    },
  };
}

describe('scoring details', () => {
  it('byes: team and innings byes, bowler concedes nothing, 4 byes keep strike', () => {
    const r = applyDelivery(fresh(), bye(4));
    expect(r.state).toMatchObject({ runs: 4, byes: 4, strikerId: 'A1' });
    expect(r.state.bowling.B11?.runsConceded).toBe(0);
    expect(r.ball.outcomeCode).toBe('B4');
    expect(play(fresh(), bye(1)).strikerId).toBe('A2');
  });

  it('sixes and twos are recorded for batter and bowler', () => {
    const s = play(fresh(), run(6), run(2));
    expect(s.batting.A1).toMatchObject({ runs: 8, sixes: 1, balls: 2 });
    expect(s.bowling.B11).toMatchObject({ sixes: 1, runsConceded: 8 });
  });

  it('no-ball with an odd run swaps strike; plain no-ball code is "NB"', () => {
    const r = applyDelivery(fresh(), noBall(1));
    expect(r.state.strikerId).toBe('A2');
    expect(applyDelivery(fresh(), noBall()).ball.outcomeCode).toBe('NB');
  });

  it('wide + 4 runs is coded WD+4 and charged to the bowler', () => {
    const r = applyDelivery(fresh(), wide(4));
    expect(r.state.runs).toBe(5);
    expect(r.state.bowling.B11?.runsConceded).toBe(5);
    expect(r.ball.outcomeCode).toBe('WD+4');
  });

  it('maiden: zero charged in the over (byes allowed); a wide spoils it', () => {
    const maiden = play(fresh(), dot, bye(1), dot, dot, dot, dot);
    expect(maiden.bowling.B11?.maidens).toBe(1);
    const spoiled = play(fresh(), wide(), ...times(6, dot));
    expect(spoiled.bowling.B11?.maidens).toBe(0);
  });

  it('wicket off the 6th legal ball: new batter goes to the non-striker end for the next over', () => {
    const s = play(fresh(), ...times(5, dot), out('bowled'));
    expect(s.strikerId).toBe('A2');
    expect(s.nonStrikerId).toBe('A3');
  });

  it('stumped off a 1-run wide: 1 run, wicket credited, no legal ball, new batter on strike', () => {
    const r = applyDelivery(fresh(), out('stumped', { base: wide() }));
    expect(r.state).toMatchObject({ runs: 1, wickets: 1, legalBalls: 0, strikerId: 'A3' });
    expect(r.ball).toMatchObject({
      isLegal: false,
      bowlerCredited: true,
      outcomeCode: 'WD:stumped',
    });
    expect(applyDelivery(fresh(), out('stumped')).ball.outcomeCode).toBe('W:stumped');
  });

  it('run out of the striker is coded RO:s', () => {
    const r = applyDelivery(fresh(), out('run_out'));
    expect(r.ball.outcomeCode).toBe('RO:s');
    expect(r.state.strikerId).toBe('A3');
  });

  it('partnership accumulates and resets on a wicket', () => {
    const s = play(fresh(), run(4), wide(), dot);
    expect(s).toMatchObject({ partnershipRuns: 5, partnershipBalls: 2 });
    expect(play(s, out('lbw'))).toMatchObject({ partnershipRuns: 0, partnershipBalls: 0 });
  });

  it('target reached by a wide ends the innings', () => {
    const s = play({ ...fresh(10), runs: 9 }, wide());
    expect(s).toMatchObject({ status: 'completed', endReason: 'target' });
  });

  it('does not mutate its input', () => {
    const s = fresh();
    const snapshot = JSON.stringify(s);
    applyDelivery(s, out('caught'));
    applyDelivery(s, noBall(6));
    expect(JSON.stringify(s)).toBe(snapshot);
  });
});

describe('validation', () => {
  it.each([
    ['bat runs 5', { ...dot, runsBat: 5 }],
    ['extras on a fair ball', { ...dot, extraRuns: 1 }],
    ['wide with bat runs', { ...wide(), runsBat: 1 }],
    ['wide of 6', wide(5)],
    ['no-ball with 2 penalty runs', { ...noBall(), extraRuns: 2 }],
    ['bye with bat runs', { ...bye(1), runsBat: 1 }],
    ['bye of 0', bye(0)],
    ['leg-bye of 5', legBye(5)],
    ['run out with runs', out('run_out', { base: run(1) })],
    ['run out off a no-ball', out('run_out', { base: noBall() })],
    ['run out without fielder', out('run_out', { fielderId: null })],
    ['bowled non-striker', out('bowled', { dismissed: 'non_striker' })],
    ['stumped without keeper', out('stumped', { fielderId: null })],
    ['stumped off a 2-run wide', out('stumped', { base: wide(1) })],
    ['stumped off a bye', out('stumped', { base: bye(1) })],
    ['stumped with bat runs', out('stumped', { base: run(1) })],
    ['caught off a no-ball', out('caught', { base: noBall() })],
    ['bowled with runs', out('bowled', { base: run(1) })],
    ['caught without fielder', out('caught', { fielderId: null })],
    ['lbw with fielder', out('lbw', { fielderId: 'B3' })],
  ])('rejects %s', (_name, outcome) => {
    expect(() => applyDelivery(fresh(), outcome)).toThrow(engineError('INVALID_OUTCOME'));
  });

  it('requires a bowler and both batters', () => {
    expect(() => applyDelivery({ ...fresh(), currentBowlerId: null }, dot)).toThrow(
      engineError('NO_BOWLER'),
    );
    expect(() => applyDelivery({ ...fresh(), strikerId: null }, dot)).toThrow(
      engineError('NO_BATTERS'),
    );
    expect(() => applyDelivery({ ...fresh(), nonStrikerId: null }, dot)).toThrow(
      engineError('NO_BATTERS'),
    );
  });

  it('EngineError carries a code', () => {
    const e = new EngineError('X', 'msg');
    expect(e).toBeInstanceOf(Error);
    expect(e).toMatchObject({ name: 'EngineError', code: 'X', message: 'msg' });
  });
});

describe('startInnings', () => {
  it('puts openers in with positions 1 and 2 and no bowler', () => {
    const s = startInnings({ inningsNo: 1, battingTeam: A, bowlingTeam: B, target: null });
    expect(s).toMatchObject({
      strikerId: 'A1',
      nonStrikerId: 'A2',
      currentBowlerId: null,
      nextBattingOrder: 3,
    });
    expect(Object.keys(s.batting)).toEqual(['A1', 'A2']);
  });

  it('orders the lineup by batting order, not array order', () => {
    const shuffled = { ...A, players: [...A.players].reverse() };
    expect(
      startInnings({ inningsNo: 1, battingTeam: shuffled, bowlingTeam: B, target: null })
        .battingLineup[0],
    ).toBe('A1');
  });

  it.each([
    [{ inningsNo: 1 as const, target: 100 }],
    [{ inningsNo: 2 as const, target: null }],
    [{ inningsNo: 2 as const, target: 0 }],
  ])('rejects a bad target %j', (input) => {
    expect(() => startInnings({ ...input, battingTeam: A, bowlingTeam: B })).toThrow(
      engineError('BAD_TARGET'),
    );
  });

  it('rejects identical teams and teams without 11 players', () => {
    expect(() =>
      startInnings({ inningsNo: 1, battingTeam: A, bowlingTeam: A, target: null }),
    ).toThrow(engineError('BAD_TEAM'));
    const ten = { ...B, players: B.players.slice(0, 10) };
    expect(() =>
      startInnings({ inningsNo: 1, battingTeam: A, bowlingTeam: ten, target: null }),
    ).toThrow(engineError('BAD_TEAM'));
  });
});

describe('selectNextBowler', () => {
  const between: InningsState = { ...fresh(), currentBowlerId: null };

  it('rejects when the innings is over, an over is in progress, or the team is wrong', () => {
    expect(() => selectNextBowler({ ...between, status: 'completed' }, B, scripted(1))).toThrow(
      engineError('INNINGS_OVER'),
    );
    expect(() => selectNextBowler(fresh(), B, scripted(1))).toThrow(
      engineError('OVER_IN_PROGRESS'),
    );
    expect(() => selectNextBowler(between, A, scripted(1))).toThrow(engineError('BAD_TEAM'));
  });

  it('weights by skill using the supplied Rng', () => {
    const s = selectNextBowler(between, B, scriptedRng({ picks: ['B8'] }));
    expect(s.currentBowlerId).toBe('B8');
  });

  it('avoids a pick that would make the remaining overs impossible', () => {
    // Over 18 starts (108 balls). B11 bowled over 17. B7..B10 have 4 overs; B11 has 3; B12-like spare: none.
    // A 6th bowler (B6) with 1 over left. Overs 18 and 19 remain: B11 cannot bowl 18, so B6 must, then B11 bowls 19.
    const six = syntheticTeam('B', { bowlers: 6 });
    const s: InningsState = {
      ...between,
      legalBalls: 108,
      previousOverBowlerId: 'B11',
      bowling: {
        B6: { ...emptyBowler('B6'), legalBalls: 18 },
        B7: { ...emptyBowler('B7'), legalBalls: 24 },
        B8: { ...emptyBowler('B8'), legalBalls: 24 },
        B9: { ...emptyBowler('B9'), legalBalls: 24 },
        B10: { ...emptyBowler('B10'), legalBalls: 18 },
        B11: { ...emptyBowler('B11'), legalBalls: 18 },
      },
    };
    // B6 and B10 each have 1 over left; either keeps over 19 for B11, so both are feasible.
    expect(['B6', 'B10']).toContain(selectNextBowler(s, six, scripted(3)).currentBowlerId);
    // Now only B10 has an over left besides B11: B10 is the only feasible pick.
    const tight = { ...s, bowling: { ...s.bowling, B6: { ...emptyBowler('B6'), legalBalls: 24 } } };
    expect(selectNextBowler(tight, six, scripted(3)).currentBowlerId).toBe('B10');
  });

  it('skips a bowler with overs left whose pick would strand the last overs', () => {
    // Over 17 starts; overs 18 and 19 remain after it. B11 (previous over) is done.
    // B10 has 2 overs left, B9 has 1. Picking B9 leaves B10 to bowl 18 and 19 back to
    // back, so only B10 is feasible now (then B9, then B10).
    const s: InningsState = {
      ...between,
      legalBalls: 102,
      previousOverBowlerId: 'B11',
      bowling: {
        B7: { ...emptyBowler('B7'), legalBalls: 24 },
        B8: { ...emptyBowler('B8'), legalBalls: 24 },
        B9: { ...emptyBowler('B9'), legalBalls: 18 },
        B10: { ...emptyBowler('B10'), legalBalls: 12 },
        B11: { ...emptyBowler('B11'), legalBalls: 24 },
      },
    };
    for (let seed = 0; seed < 50; seed++) {
      expect(selectNextBowler(s, B, scripted(seed)).currentBowlerId).toBe('B10');
    }
  });

  it('throws when nobody can bowl', () => {
    const s: InningsState = {
      ...between,
      previousOverBowlerId: 'B11',
      bowling: Object.fromEntries(
        ['B7', 'B8', 'B9', 'B10'].map((id) => [id, { ...emptyBowler(id), legalBalls: 24 }]),
      ),
    };
    expect(() => selectNextBowler({ ...s, legalBalls: 30 }, B, scripted(1))).toThrow(
      engineError('NO_ELIGIBLE_BOWLER'),
    );
  });
});

describe('canCompleteOvers (exact against brute force)', () => {
  function brute(quotas: Map<string, number>, remaining: number, last: string): boolean {
    if (remaining === 0) return true;
    for (const [id, q] of quotas) {
      if (id === last || q === 0) continue;
      quotas.set(id, q - 1);
      const ok = brute(quotas, remaining - 1, id);
      quotas.set(id, q);
      if (ok) return true;
    }
    return false;
  }

  it('agrees with exhaustive search on 3,000 random configurations', () => {
    let x = 42;
    const rand = (n: number) => {
      x = (x * 1103515245 + 12345) % 2147483648;
      return x % n;
    };
    let feasible = 0;
    for (let i = 0; i < 3000; i++) {
      const n = 2 + rand(4);
      const quotas = new Map(
        Array.from({ length: n }, (_, k) => [`P${String(k)}`, rand(5)] as [string, number]),
      );
      const remaining = rand(9);
      const picked = `P${String(rand(n))}`;
      const expected = brute(new Map(quotas), remaining, picked);
      if (expected) feasible++;
      expect(canCompleteOvers(quotas, remaining, picked)).toBe(expected);
    }
    expect(feasible).toBeGreaterThan(300);
  });
});

describe('matchResult and resultText', () => {
  it('rejects an unfinished or first innings', () => {
    expect(() => matchResult(fresh(171))).toThrow(engineError('MATCH_NOT_OVER'));
    expect(() => matchResult({ ...fresh(), status: 'completed' })).toThrow(
      engineError('MATCH_NOT_OVER'),
    );
    expect(() => matchResult({ ...fresh(171), status: 'completed', target: null })).toThrow(
      engineError('MATCH_NOT_OVER'),
    );
  });

  it('pluralises margins', () => {
    const name = (id: string) => `Team ${id}`;
    expect(resultText({ kind: 'runs', winnerTeamId: 'B', margin: 23 }, name)).toBe(
      'Team B won by 23 runs',
    );
    expect(resultText({ kind: 'wickets', winnerTeamId: 'A', margin: 1 }, name)).toBe(
      'Team A won by 1 wicket',
    );
    expect(resultText({ kind: 'wickets', winnerTeamId: 'A', margin: 6 }, name)).toBe(
      'Team A won by 6 wickets',
    );
  });
});
