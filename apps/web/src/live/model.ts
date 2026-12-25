import {
  economy,
  strikeRate,
  type BallDTO,
  type EligibleWindow,
  type MatchSnapshot,
} from '@krikbuzz/shared';

/**
 * Pure live-match state (plan §9.8). Two cursors move independently: `feedSeq` is the last
 * ball in the feed, with no gaps before it, and `board.asOfSeq` is the ball the scoreboard
 * describes. Every ball is applied at most once to each, in order.
 */
export interface MatchState {
  board: MatchSnapshot;
  feed: BallDTO[];
  feedSeq: number;
  eligible: EligibleWindow | null;
  /** Ball seq that `eligible` describes; older information never replaces newer. */
  eligibleAt: number;
  /** Commentary that arrived before its ball, by seq. */
  early: ReadonlyMap<number, Commentary>;
}

export type Commentary = NonNullable<BallDTO['commentary']>;

/** Balls kept in memory: about eight matches of scrolling back, or a long time offline. */
const FEED_LIMIT = 2000;

export const fromSnapshot = (snap: MatchSnapshot): MatchState => ({
  board: snap,
  feed: [],
  feedSeq: snap.asOfSeq,
  eligible: snap.eligible,
  eligibleAt: snap.asOfSeq,
  early: new Map(),
});

const numeric = (s: string | null) => (s === null ? null : Number(s));

/** True when the snapshot must be read again because the ball changes who is on the board. */
export function needsSnapshot(ball: BallDTO): boolean {
  return (
    ball.wicket !== null ||
    (ball.legal && ball.score.legalBalls % 6 === 0) ||
    ball.score.required === 0
  );
}

/**
 * Moves the board on by one ball. A ball from another innings or match is left to the
 * snapshot, because the ball alone does not say who plays in it.
 */
export function advanceBoard(board: MatchSnapshot, ball: BallDTO): MatchSnapshot {
  if (ball.seq <= board.asOfSeq) return board;
  if (ball.cycle !== board.cycle || ball.innings !== board.innings) return board;

  // Runs that make the batters change ends: a wide or no-ball itself is not run.
  const penalty = ball.extra?.type === 'wide' || ball.extra?.type === 'no_ball' ? 1 : 0;
  const crossed = (ball.runs.total - penalty) % 2 === 1;
  const overDone = ball.legal && ball.score.legalBalls % 6 === 0;
  const swap = crossed !== overDone;
  const batters = board.batters.map((b) => {
    const faced = b.id === ball.batter.id;
    const onStrike = ball.wicket === null ? faced !== swap : b.onStrike;
    if (!faced) return { ...b, onStrike };
    const { runs, balls } = ball.batterAfter;
    return {
      ...b,
      onStrike,
      runs,
      balls,
      fours: b.fours + (ball.boundary === 'four' ? 1 : 0),
      sixes: b.sixes + (ball.boundary === 'six' ? 1 : 0),
      strikeRate: numeric(strikeRate(runs, balls)),
    };
  });

  const [overs = '0', part = '0'] = ball.bowlerAfter.overs.split('.');
  const legalBalls = Number(overs) * 6 + Number(part);
  const same = board.bowler?.id === ball.bowler.id ? board.bowler : null;
  return {
    ...board,
    asOfSeq: ball.seq,
    lastSeq: Math.max(board.lastSeq, ball.seq),
    score: ball.score,
    inningsList: board.inningsList.map((i) =>
      i.innings === ball.innings ? { ...i, score: ball.score } : i,
    ),
    batters,
    bowler: {
      id: ball.bowler.id,
      name: ball.bowler.name,
      overs: ball.bowlerAfter.overs,
      legalBalls,
      runs: ball.bowlerAfter.runs,
      wickets: ball.bowlerAfter.wickets,
      economy: numeric(economy(ball.bowlerAfter.runs, legalBalls)),
      maidens: same?.maidens ?? 0,
      wides: (same?.wides ?? 0) + (ball.extra?.type === 'wide' ? 1 : 0),
      noBalls: (same?.noBalls ?? 0) + (ball.extra?.type === 'no_ball' ? 1 : 0),
    },
    partnership: {
      runs: board.partnership.runs + ball.runs.total,
      balls: board.partnership.balls + (ball.legal ? 1 : 0),
    },
  };
}

/**
 * Applies balls in seq order: repeats are ignored, and balls after a gap are handed back
 * so the caller can fetch what is missing.
 */
export function applyBalls(
  state: MatchState,
  incoming: Iterable<BallDTO>,
): { state: MatchState; applied: BallDTO[]; held: BallDTO[] } {
  const sorted = [...incoming].sort((a, b) => a.seq - b.seq);
  const applied: BallDTO[] = [];
  const held: BallDTO[] = [];
  let { feedSeq, board } = state;
  for (const ball of sorted) {
    if (ball.seq <= feedSeq) continue;
    if (ball.seq > feedSeq + 1) {
      if (held.at(-1)?.seq !== ball.seq) held.push(ball);
      continue;
    }
    const line = ball.commentary ?? state.early.get(ball.seq) ?? null;
    applied.push(line === ball.commentary ? ball : { ...ball, commentary: line });
    feedSeq = ball.seq;
    board = advanceBoard(board, ball);
  }
  if (applied.length === 0) return { state, applied, held };
  return {
    state: { ...state, board, feedSeq, feed: [...state.feed, ...applied].slice(-FEED_LIMIT) },
    applied,
    held,
  };
}

/** Puts a newer snapshot on the board, then re-applies any balls that arrived after it. */
export function applySnapshot(state: MatchState, snap: MatchSnapshot): MatchState {
  let board = snap;
  for (const ball of state.feed) board = advanceBoard(board, ball);
  if (board.asOfSeq < state.board.asOfSeq) return state;
  return applyEligible({ ...state, board }, snap.eligible, snap.asOfSeq);
}

export function applyEligible(
  state: MatchState,
  eligible: EligibleWindow | null,
  at: number,
): MatchState {
  return at < state.eligibleAt ? state : { ...state, eligible, eligibleAt: at };
}

/** Adds older balls in front of the feed. They never touch the scoreboard. */
export function prependHistory(state: MatchState, balls: BallDTO[]): MatchState {
  const first = state.feed[0]?.seq ?? state.feedSeq + 1;
  const older = balls.filter((b) => b.seq < first);
  return older.length === 0 ? state : { ...state, feed: [...older, ...state.feed] };
}

/** The balls of the over being bowled, or of the last one while the next has not started. */
export function thisOver(feed: BallDTO[]): BallDTO[] {
  const last = feed.at(-1);
  if (last === undefined) return [];
  let i = feed.length;
  while (i > 0) {
    const b = feed[i - 1];
    if (b?.cycle !== last.cycle || b.innings !== last.innings || b.over !== last.over) break;
    i--;
  }
  return feed.slice(i);
}

/** Adds a commentary line to its ball, or keeps it until the ball arrives. */
export function applyCommentary(state: MatchState, seq: number, line: Commentary): MatchState {
  if (seq > state.feedSeq) {
    const early = new Map([...state.early].filter(([s]) => s > state.feedSeq));
    return { ...state, early: early.set(seq, line) };
  }
  const feed = state.feed.map((b) => (b.seq === seq ? { ...b, commentary: line } : b));
  return { ...state, feed };
}

/** The oldest of the last `window` balls still without a line; null when none is missing. */
export function firstWithoutCommentary(state: MatchState, window: number): number | null {
  const from = state.feedSeq - window;
  return state.feed.find((b) => b.seq > from && b.commentary === null)?.seq ?? null;
}
