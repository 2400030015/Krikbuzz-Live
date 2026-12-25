/**
 * A practice match for the demo admin page. It runs on the shared match engine in this browser
 * only: nothing is sent to the server, and the real match is never touched.
 */
import {
  SEED_TEAMS,
  ballsRemaining,
  currentRunRate,
  economy,
  formatOvers,
  requiredRunRate,
  runsRequired,
  simulateDelivery,
  startInnings,
  strikeRate,
  type BallDTO,
  type BallFacts,
  type EngineTeam,
  type InningsState,
  type MatchSnapshot,
  type OutcomeCategory,
  type Score,
  type SimulateBody,
} from '@krikbuzz/shared';

const STREAM = 'practice';

export const practiceTeam = (index: number): EngineTeam => {
  const t = SEED_TEAMS[index];
  if (t === undefined) throw new Error('no such team');
  return {
    id: t.shortCode,
    players: t.players.map((p, i) => ({
      id: `${t.shortCode}-${String(i + 1)}`,
      battingOrder: i + 1,
      batSkill: p.batSkill,
      bowlSkill: p.bowlSkill,
      bowlType: p.bowlType,
      isKeeper: p.role === 'wk',
    })),
  };
};
const names = new Map<string, string>(
  SEED_TEAMS.flatMap((t) =>
    t.players.map((p, i) => [`${t.shortCode}-${String(i + 1)}`, p.shortName] as const),
  ),
);
const player = (id: string) => ({ id, name: names.get(id) ?? id });
const ref = (id: string) => ({
  id,
  short: id,
  name: SEED_TEAMS.find((t) => t.shortCode === id)?.name ?? id,
});
const num = (s: string | null) => (s === null ? null : Number(s));

const scoreOf = (runs: number, wickets: number, balls: number, target: number | null): Score => ({
  runs,
  wickets,
  overs: formatOvers(balls),
  legalBalls: balls,
  crr: Number(currentRunRate(runs, balls)),
  target,
  required: target === null ? null : runsRequired(target, runs),
  ballsRemaining: ballsRemaining(balls),
  rrr: num(requiredRunRate(target, runs, balls)),
});

const RUNS = ['no run', '1 run', '2 runs', '3 runs', 'four', '5 runs', 'six'];
function says(b: BallFacts): string {
  if (b.wicketKind !== null && b.dismissedId !== null) {
    return `${player(b.dismissedId).name} is out, ${b.wicketKind.replace('_', ' ')}`;
  }
  const extra = String(b.totalRuns);
  switch (b.extraType) {
    case 'wide':
      return `wide, ${extra} to the total`;
    case 'no_ball':
      return `no ball, ${extra} to the total`;
    case 'bye':
      return `${extra} bye${b.totalRuns === 1 ? '' : 's'}`;
    case 'leg_bye':
      return `${extra} leg bye${b.totalRuns === 1 ? '' : 's'}`;
    case 'none':
      return RUNS[b.runsBat] ?? `${String(b.runsBat)} runs`;
  }
}

export function ballOf(b: BallFacts, seq: number, short: string): BallDTO {
  return {
    seq,
    matchId: 'demo',
    cycle: 1,
    innings: b.inningsNo,
    over: b.overIndex,
    overNumber: b.overIndex + 1,
    ball: b.ballInOver,
    deliveryInOver: b.deliveryInOver,
    label: `${String(b.overIndex)}.${String(b.ballInOver)}`,
    batter: player(b.batterId),
    nonStriker: player(b.nonStrikerId),
    bowler: player(b.bowlerId),
    runs: { bat: b.runsBat, extras: b.extraRuns, total: b.totalRuns },
    extra: b.extraType === 'none' ? null : { type: b.extraType, runs: b.extraRuns },
    legal: b.isLegal,
    freeHit: b.isFreeHit,
    wicket:
      b.wicketKind === null || b.dismissedId === null
        ? null
        : {
            kind: b.wicketKind,
            playerOut: player(b.dismissedId),
            bowlerCredited: b.bowlerCredited,
          },
    boundary: b.runsBat === 4 ? 'four' : b.runsBat === 6 ? 'six' : null,
    outcome: b.outcomeCode,
    score: scoreOf(b.teamRunsAfter, b.teamWicketsAfter, b.teamLegalBallsAfter, b.target),
    batterAfter: { runs: b.batterRunsAfter, balls: b.batterBallsAfter },
    bowlerAfter: {
      overs: formatOvers(b.bowlerLegalBallsAfter),
      runs: b.bowlerRunsAfter,
      wickets: b.bowlerWicketsAfter,
    },
    description: `${player(b.bowlerId).name} to ${player(b.batterId).name}, ${says(b)}. ${short} ${String(b.teamRunsAfter)}/${String(b.teamWicketsAfter)}.`,
    recordedAt: new Date().toISOString(),
    commentary: null,
  };
}

export function boardOf(s: InningsState, seq: number, bowlerId: string | null): MatchSnapshot {
  const score = scoreOf(s.runs, s.wickets, s.legalBalls, s.target);
  const bowler = bowlerId === null ? undefined : s.bowling[bowlerId];
  return {
    id: 'demo',
    status: 'live',
    cycle: 1,
    format: 'T20',
    teams: { batting: ref(s.battingTeamId), bowling: ref(s.bowlingTeamId) },
    innings: s.inningsNo,
    score,
    lastSeq: seq,
    asOfSeq: seq,
    streamInstanceId: STREAM,
    result: null,
    tossWinnerId: s.battingTeamId,
    battingFirstId: s.battingTeamId,
    inningsList: [
      {
        innings: s.inningsNo,
        team: ref(s.battingTeamId),
        status: s.status,
        endReason: s.endReason,
        score,
      },
    ],
    batters: Object.values(s.batting)
      .filter((b) => !b.isOut)
      .map((b) => ({
        ...player(b.playerId),
        position: b.position,
        runs: b.runs,
        balls: b.balls,
        fours: b.fours,
        sixes: b.sixes,
        strikeRate: num(strikeRate(b.runs, b.balls)),
        out: false,
        dismissal: null,
        onStrike: b.playerId === s.strikerId,
      })),
    bowler:
      bowler === undefined
        ? null
        : {
            ...player(bowler.playerId),
            overs: formatOvers(bowler.legalBalls),
            legalBalls: bowler.legalBalls,
            maidens: bowler.maidens,
            runs: bowler.runsConceded,
            wickets: bowler.wickets,
            economy: num(economy(bowler.runsConceded, bowler.legalBalls)),
            wides: bowler.wides,
            noBalls: bowler.noBalls,
          },
    thisOver: { over: 0, balls: [] },
    partnership: { runs: s.partnershipRuns, balls: s.partnershipBalls },
    eligible: { cycle: 1, innings: s.inningsNo, over: 1, windowId: 'w1' },
  };
}

const FORCED: Record<NonNullable<SimulateBody['outcome']>, OutcomeCategory> = {
  '0': 'dot',
  '1': 'r1',
  '2': 'r2',
  '3': 'r3',
  '4': 'r4',
  '6': 'r6',
  W: 'wicket',
  Wd: 'wide',
  Nb: 'no_ball',
  B: 'bye',
  Lb: 'leg_bye',
};

export interface Practice {
  seed: number;
  state: InningsState;
  board: MatchSnapshot;
  feed: BallDTO[];
}

const batting = practiceTeam(0);
const bowling = practiceTeam(1);

/** Bowls one ball. Throws the server's own message for a result the rules do not allow. */
export function bowlPractice(p: Practice, outcome?: SimulateBody['outcome']): Practice {
  if (outcome === 'W' && p.state.freeHitPending) {
    throw new Error('Only a run out is possible on a free hit');
  }
  const { state, ball } = simulateDelivery(
    p.state,
    { seed: p.seed, battingTeam: batting, bowlingTeam: bowling },
    outcome === undefined ? undefined : FORCED[outcome],
  );
  const seq = p.board.lastSeq + 1;
  return {
    seed: p.seed,
    state,
    board: boardOf(state, seq, ball.bowlerId),
    feed: [...p.feed, ballOf(ball, seq, batting.id)],
  };
}

/** An innings that is already six overs old, so the board has something on it. */
export function startPractice(seed: number): Practice {
  const state = startInnings({
    inningsNo: 1,
    battingTeam: batting,
    bowlingTeam: bowling,
    target: null,
  });
  let p: Practice = { seed, state, board: boardOf(state, 0, null), feed: [] };
  while (p.state.status === 'live' && p.state.legalBalls < 38) p = bowlPractice(p);
  return p;
}
