/**
 * Scoring rules (plan §7.5): a pure state machine. applyDelivery never mutates its input.
 */
import type { Rng } from './rng.js';
import {
  BALLS_PER_OVER,
  EngineError,
  MAX_LEGAL_BALLS,
  MAX_OVERS_PER_BOWLER,
  MAX_WICKETS,
  OVERS_PER_INNINGS,
  type BallFacts,
  type BatterStats,
  type BowlerStats,
  type DeliveryOutcome,
  type DeliveryResult,
  type EnginePlayer,
  type EngineTeam,
  type InningsState,
  type MatchResult,
} from './types.js';

const BAT_RUNS = new Set([0, 1, 2, 3, 4, 6]);
const WIDE_RUNS = new Set([1, 2, 3, 4, 5]);
const BOWLER_CREDITED = new Set(['bowled', 'caught', 'lbw', 'stumped']);

function newBatter(playerId: string, position: number): BatterStats {
  return {
    playerId,
    position,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    dots: 0,
    isOut: false,
    dismissalKind: null,
    dismissedByBowlerId: null,
    outAtDelivery: null,
  };
}

function newBowler(playerId: string): BowlerStats {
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

function lineupOf(team: EngineTeam): string[] {
  if (team.players.length !== 11) {
    throw new EngineError('BAD_TEAM', `team ${team.id} must have 11 players`);
  }
  return [...team.players].sort((a, b) => a.battingOrder - b.battingOrder).map((p) => p.id);
}

export interface StartInningsInput {
  inningsNo: 1 | 2;
  battingTeam: EngineTeam;
  bowlingTeam: EngineTeam;
  /** Required for innings 2, forbidden for innings 1. */
  target: number | null;
}

/** Openers (batting orders 1 and 2) in; no bowler yet (call selectNextBowler). */
export function startInnings({
  inningsNo,
  battingTeam,
  bowlingTeam,
  target,
}: StartInningsInput): InningsState {
  if ((inningsNo === 1) !== (target === null) || (target !== null && target < 1)) {
    throw new EngineError('BAD_TARGET', 'innings 1 has no target; innings 2 needs target >= 1');
  }
  if (battingTeam.id === bowlingTeam.id) {
    throw new EngineError('BAD_TEAM', 'batting and bowling teams must differ');
  }
  lineupOf(bowlingTeam);
  const lineup = lineupOf(battingTeam);
  const [striker, nonStriker] = lineup as [string, string];
  return {
    inningsNo,
    battingTeamId: battingTeam.id,
    bowlingTeamId: bowlingTeam.id,
    battingLineup: lineup,
    target,
    status: 'live',
    endReason: null,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    deliveryIndex: 0,
    strikerId: striker,
    nonStrikerId: nonStriker,
    currentBowlerId: null,
    previousOverBowlerId: null,
    nextBattingOrder: 3,
    freeHitPending: false,
    partnershipRuns: 0,
    partnershipBalls: 0,
    wides: 0,
    noBalls: 0,
    byes: 0,
    legByes: 0,
    overDeliveries: 0,
    overConceded: 0,
    batting: { [striker]: newBatter(striker, 1), [nonStriker]: newBatter(nonStriker, 2) },
    bowling: {},
  };
}

/** Throws EngineError when an outcome breaks the Laws as modelled (plan §7.5). */
export function validateOutcome(o: DeliveryOutcome, freeHit: boolean): void {
  const bad = (msg: string): never => {
    throw new EngineError('INVALID_OUTCOME', msg);
  };
  if (!BAT_RUNS.has(o.runsBat)) bad(`runsBat must be 0,1,2,3,4 or 6, got ${String(o.runsBat)}`);
  switch (o.extraType) {
    case 'none':
      if (o.extraRuns !== 0) bad('a fair delivery has no extras');
      break;
    case 'wide':
      if (o.runsBat !== 0 || !WIDE_RUNS.has(o.extraRuns))
        bad('a wide has 1–5 extras and no bat runs');
      break;
    case 'no_ball':
      if (o.extraRuns !== 1) bad('a no-ball carries exactly 1 penalty run');
      break;
    case 'bye':
    case 'leg_bye':
      if (o.runsBat !== 0 || o.extraRuns < 1 || o.extraRuns > 4)
        bad('byes/leg-byes are 1–4 extras with no bat runs');
      break;
  }
  const w = o.wicket;
  if (w === null) return;
  if (freeHit && w.kind !== 'run_out') {
    throw new EngineError(
      'FREE_HIT_DISMISSAL',
      `only a run out is possible on a free hit, not ${w.kind}`,
    );
  }
  if (w.kind === 'run_out') {
    if (o.extraType !== 'none' || o.runsBat !== 0)
      bad('run outs are modelled with no runs completed off a fair delivery');
    if (w.fielderId === null) bad('a run out needs a fielder');
    return;
  }
  if (w.dismissed !== 'striker') bad(`${w.kind} dismisses the striker`);
  if (w.kind === 'stumped') {
    if (w.fielderId === null) bad('a stumping needs the keeper');
    if (o.extraType === 'wide' ? o.extraRuns !== 1 : o.extraType !== 'none' || o.runsBat !== 0) {
      bad('a stumping is off a fair dot ball or a 1-run wide');
    }
    return;
  }
  if (o.extraType !== 'none' || o.runsBat !== 0)
    bad(`${w.kind} is modelled off a fair delivery with no runs`);
  if ((w.kind === 'caught') !== (w.fielderId !== null)) bad('only a catch names a fielder here');
}

/** Short code stored in balls.outcome_code, e.g. "4", "W:caught", "WD+1", "NB+4", "LB2", "RO:ns". */
export function outcomeCode(o: DeliveryOutcome): string {
  if (o.wicket !== null) {
    if (o.wicket.kind === 'run_out') return o.wicket.dismissed === 'striker' ? 'RO:s' : 'RO:ns';
    return o.extraType === 'wide' ? `WD:${o.wicket.kind}` : `W:${o.wicket.kind}`;
  }
  switch (o.extraType) {
    case 'none':
      return String(o.runsBat);
    case 'wide':
      return o.extraRuns === 1 ? 'WD' : `WD+${String(o.extraRuns - 1)}`;
    case 'no_ball':
      return o.runsBat === 0 ? 'NB' : `NB+${String(o.runsBat)}`;
    case 'bye':
      return `B${String(o.extraRuns)}`;
    case 'leg_bye':
      return `LB${String(o.extraRuns)}`;
  }
}

function requireLive(s: InningsState): { striker: string; nonStriker: string; bowler: string } {
  if (s.status !== 'live') throw new EngineError('INNINGS_OVER', 'the innings has ended');
  if (s.currentBowlerId === null)
    throw new EngineError('NO_BOWLER', 'select a bowler before the over');
  if (s.strikerId === null || s.nonStrikerId === null) {
    throw new EngineError('NO_BATTERS', 'both batters must be in');
  }
  return { striker: s.strikerId, nonStriker: s.nonStrikerId, bowler: s.currentBowlerId };
}

/** Applies one delivery (plan §7.5 table and rules). */
export function applyDelivery(state: InningsState, outcome: DeliveryOutcome): DeliveryResult {
  const { striker, nonStriker, bowler: bowlerId } = requireLive(state);
  const isFreeHit = state.freeHitPending;
  validateOutcome(outcome, isFreeHit);

  const { runsBat, extraType, extraRuns, wicket } = outcome;
  const isLegal = extraType !== 'wide' && extraType !== 'no_ball';
  const totalRuns = runsBat + extraRuns;
  const facedBall = extraType !== 'wide';
  const chargedToBowler = runsBat + (isLegal ? 0 : extraRuns);
  const deliveryIndex = state.deliveryIndex + 1;
  const overIndex = Math.floor(state.legalBalls / BALLS_PER_OVER);
  const ballInOver = (state.legalBalls % BALLS_PER_OVER) + 1;
  const deliveryInOver = state.overDeliveries + 1;

  // Striker's figures.
  const prevBatter = state.batting[striker] as BatterStats;
  const batter: BatterStats = {
    ...prevBatter,
    runs: prevBatter.runs + runsBat,
    balls: prevBatter.balls + (facedBall ? 1 : 0),
    fours: prevBatter.fours + (runsBat === 4 ? 1 : 0),
    sixes: prevBatter.sixes + (runsBat === 6 ? 1 : 0),
    dots: prevBatter.dots + (isLegal && runsBat === 0 ? 1 : 0),
  };
  const batting: Record<string, BatterStats> = { ...state.batting, [striker]: batter };

  // Bowler's figures.
  const prevBowler = state.bowling[bowlerId] ?? newBowler(bowlerId);
  const credited = wicket !== null && BOWLER_CREDITED.has(wicket.kind);
  const bowler: BowlerStats = {
    ...prevBowler,
    legalBalls: prevBowler.legalBalls + (isLegal ? 1 : 0),
    runsConceded: prevBowler.runsConceded + chargedToBowler,
    wickets: prevBowler.wickets + (credited ? 1 : 0),
    wides: prevBowler.wides + (extraType === 'wide' ? 1 : 0),
    noBalls: prevBowler.noBalls + (extraType === 'no_ball' ? 1 : 0),
    dots: prevBowler.dots + (isLegal && chargedToBowler === 0 ? 1 : 0),
    fours: prevBowler.fours + (runsBat === 4 ? 1 : 0),
    sixes: prevBowler.sixes + (runsBat === 6 ? 1 : 0),
  };

  let next: InningsState = {
    ...state,
    runs: state.runs + totalRuns,
    legalBalls: state.legalBalls + (isLegal ? 1 : 0),
    deliveryIndex,
    // A free hit carries over wides and no-balls; a no-ball always sets one.
    freeHitPending: extraType === 'no_ball' || (isFreeHit && !isLegal),
    partnershipRuns: state.partnershipRuns + totalRuns,
    partnershipBalls: state.partnershipBalls + (isLegal ? 1 : 0),
    wides: state.wides + (extraType === 'wide' ? extraRuns : 0),
    noBalls: state.noBalls + (extraType === 'no_ball' ? extraRuns : 0),
    byes: state.byes + (extraType === 'bye' ? extraRuns : 0),
    legByes: state.legByes + (extraType === 'leg_bye' ? extraRuns : 0),
    overDeliveries: deliveryInOver,
    overConceded: state.overConceded + chargedToBowler,
    batting,
    bowling: { ...state.bowling, [bowlerId]: bowler },
  };

  // Strike rotation from runs actually run.
  const ranRuns =
    extraType === 'wide'
      ? extraRuns - 1
      : extraType === 'none' || extraType === 'no_ball'
        ? runsBat
        : extraRuns;
  let onStrike: string | null = striker;
  let offStrike: string | null = nonStriker;
  if (ranRuns % 2 === 1) [onStrike, offStrike] = [offStrike, onStrike];

  const changedBatters: BatterStats[] = [batter];
  let dismissedId: string | null = null;
  if (wicket !== null) {
    dismissedId = wicket.dismissed === 'striker' ? striker : nonStriker;
    const out = batting[dismissedId] as BatterStats;
    const outRow: BatterStats = {
      ...out,
      isOut: true,
      dismissalKind: wicket.kind,
      dismissedByBowlerId: credited ? bowlerId : null,
      outAtDelivery: deliveryIndex,
    };
    batting[dismissedId] = outRow;
    if (dismissedId === striker) changedBatters[0] = outRow;
    else changedBatters.push(outRow);

    const wickets = state.wickets + 1;
    let incoming: string | null = null;
    let nextBattingOrder = state.nextBattingOrder;
    if (wickets < MAX_WICKETS) {
      incoming = state.battingLineup[nextBattingOrder - 1] as string;
      const row = newBatter(incoming, nextBattingOrder);
      batting[incoming] = row;
      changedBatters.push(row);
      nextBattingOrder += 1;
    }
    // The new batter takes the dismissed batter's end (runs were 0 or a 1-run wide, so no crossing).
    if (onStrike === dismissedId) onStrike = incoming;
    else offStrike = incoming;
    next = { ...next, wickets, nextBattingOrder, partnershipRuns: 0, partnershipBalls: 0 };
  }

  const overCompleted = isLegal && next.legalBalls % BALLS_PER_OVER === 0;
  if (overCompleted) {
    const maiden = next.overConceded === 0;
    if (maiden)
      next.bowling = { ...next.bowling, [bowlerId]: { ...bowler, maidens: bowler.maidens + 1 } };
    [onStrike, offStrike] = [offStrike, onStrike];
    next = {
      ...next,
      previousOverBowlerId: bowlerId,
      currentBowlerId: null,
      overDeliveries: 0,
      overConceded: 0,
    };
  }

  const endReason =
    next.target !== null && next.runs >= next.target
      ? 'target'
      : next.wickets >= MAX_WICKETS
        ? 'all_out'
        : next.legalBalls >= MAX_LEGAL_BALLS
          ? 'overs'
          : null;
  next = { ...next, strikerId: onStrike, nonStrikerId: offStrike };
  if (endReason !== null) {
    next = {
      ...next,
      status: 'completed',
      endReason,
      currentBowlerId: null,
      freeHitPending: false,
    };
  }

  const finalBowler = next.bowling[bowlerId] as BowlerStats;
  const ball: BallFacts = {
    inningsNo: state.inningsNo,
    deliveryIndex,
    overIndex,
    ballInOver,
    deliveryInOver,
    batterId: striker,
    nonStrikerId: nonStriker,
    bowlerId,
    runsBat,
    extraType,
    extraRuns,
    totalRuns,
    isLegal,
    isFreeHit,
    isWicket: wicket !== null,
    wicketKind: wicket?.kind ?? null,
    dismissedId,
    fielderId: wicket?.fielderId ?? null,
    bowlerCredited: credited,
    teamRunsAfter: next.runs,
    teamWicketsAfter: next.wickets,
    teamLegalBallsAfter: next.legalBalls,
    batterRunsAfter: batter.runs,
    batterBallsAfter: batter.balls,
    bowlerRunsAfter: finalBowler.runsConceded,
    bowlerWicketsAfter: finalBowler.wickets,
    bowlerLegalBallsAfter: finalBowler.legalBalls,
    target: state.target,
    outcomeCode: outcomeCode(outcome),
  };

  return {
    state: next,
    ball,
    delta: { batters: changedBatters, bowler: finalBowler },
    overCompleted,
    inningsEnded: endReason !== null,
  };
}

/**
 * Can `remaining` overs still be bowled once `picked` bowls this one? Each bowler may
 * bowl at most min(quota, ceil(R/2)) of them (no consecutive overs), and `picked` at most
 * floor(R/2) because it cannot bowl the next over.
 */
export function canCompleteOvers(
  quotas: ReadonlyMap<string, number>,
  remaining: number,
  picked: string,
): boolean {
  let capacity = 0;
  for (const [id, quota] of quotas) {
    const cap = id === picked ? Math.floor(remaining / 2) : Math.ceil(remaining / 2);
    capacity += Math.min(quota, cap);
  }
  return capacity >= remaining;
}

/**
 * Chooses the next over's bowler (plan §7.5): weighted by skill among bowlers who did not
 * bowl the previous over, have overs left, and leave a feasible plan for the rest.
 */
export function selectNextBowler(
  state: InningsState,
  bowlingTeam: EngineTeam,
  rng: Rng,
): InningsState {
  if (state.status !== 'live') throw new EngineError('INNINGS_OVER', 'the innings has ended');
  if (state.currentBowlerId !== null)
    throw new EngineError('OVER_IN_PROGRESS', 'a bowler is already bowling');
  if (bowlingTeam.id !== state.bowlingTeamId)
    throw new EngineError('BAD_TEAM', 'not the fielding team');

  const bowlers = bowlingTeam.players.filter((p) => p.bowlSkill > 0);
  const quotaAfter = (p: EnginePlayer, picked: string): number =>
    MAX_OVERS_PER_BOWLER -
    Math.ceil((state.bowling[p.id]?.legalBalls ?? 0) / BALLS_PER_OVER) -
    (p.id === picked ? 1 : 0);
  const remainingAfter = OVERS_PER_INNINGS - Math.floor(state.legalBalls / BALLS_PER_OVER) - 1;

  const candidates: [string, number][] = [];
  for (const p of bowlers) {
    if (p.id === state.previousOverBowlerId || quotaAfter(p, '') <= 0) continue;
    const quotas = new Map(bowlers.map((b) => [b.id, quotaAfter(b, p.id)]));
    if (canCompleteOvers(quotas, remainingAfter, p.id)) candidates.push([p.id, p.bowlSkill]);
  }
  if (candidates.length === 0)
    throw new EngineError('NO_ELIGIBLE_BOWLER', 'no bowler can take this over');
  return { ...state, currentBowlerId: rng.weighted(candidates) };
}

/** Result once innings 2 has ended (plan §7.5 "Result"). */
export function matchResult(innings2: InningsState): MatchResult {
  if (innings2.inningsNo !== 2 || innings2.status !== 'completed' || innings2.target === null) {
    throw new EngineError('MATCH_NOT_OVER', 'result needs a completed second innings');
  }
  const { runs, target, wickets } = innings2;
  if (runs >= target)
    return { kind: 'wickets', winnerTeamId: innings2.battingTeamId, margin: MAX_WICKETS - wickets };
  if (runs === target - 1) return { kind: 'tie', winnerTeamId: null, margin: null };
  return { kind: 'runs', winnerTeamId: innings2.bowlingTeamId, margin: target - 1 - runs };
}

/** "Monsoon Kings won by 6 wickets", "… won by 1 run", "Match tied". */
export function resultText(result: MatchResult, teamName: (id: string) => string): string {
  if (result.kind === 'tie') return 'Match tied';
  const unit = result.kind === 'runs' ? 'run' : 'wicket';
  return `${teamName(result.winnerTeamId)} won by ${String(result.margin)} ${unit}${result.margin === 1 ? '' : 's'}`;
}
