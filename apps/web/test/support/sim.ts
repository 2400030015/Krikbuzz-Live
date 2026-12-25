/** Real matches from the shared engine, in the exact shapes the API sends. */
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
  type Score,
} from '@krikbuzz/shared';

export const STREAM = 'stream-1';

const team = (index: number): EngineTeam => {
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

function dto(b: BallFacts, seq: number): BallDTO {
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
    description: `Bowler to Batter, outcome ${b.outcomeCode}. AAA 1/0.`,
    recordedAt: '2026-12-25T10:00:00.000Z',
    commentary: null,
  };
}

function snapshot(s: InningsState, seq: number, bowlerId: string | null): MatchSnapshot {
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

/** One innings: `balls[n - 1]` is the ball with seq n, `snaps[n]` the API snapshot after it. */
export function innings(seed: number): { balls: BallDTO[]; snaps: MatchSnapshot[] } {
  const battingTeam = team(0);
  const bowlingTeam = team(1);
  let s = startInnings({ inningsNo: 1, battingTeam, bowlingTeam, target: null });
  const balls: BallDTO[] = [];
  const snaps = [snapshot(s, 0, null)];
  while (s.status === 'live') {
    const r = simulateDelivery(s, { seed, battingTeam, bowlingTeam });
    s = r.state;
    balls.push(dto(r.ball, balls.length + 1));
    snaps.push(snapshot(s, balls.length, r.ball.bowlerId));
  }
  return { balls, snaps };
}
