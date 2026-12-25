import { describe, expect, it } from 'vitest';
import type { BallDTO, MatchSnapshot } from '@krikbuzz/shared';
import {
  advanceBoard,
  applyBalls,
  applyCommentary,
  applyEligible,
  applySnapshot,
  firstWithoutCommentary,
  fromSnapshot,
  prependHistory,
  thisOver,
} from '../src/live/model';
import { innings } from './support/sim';

const { balls, snaps } = innings(7);
const snap = (n: number): MatchSnapshot => {
  const s = snaps[n];
  if (s === undefined) throw new Error(`no snapshot ${String(n)}`);
  return s;
};
const seqs = (list: BallDTO[]) => list.map((b) => b.seq);

describe('advanceBoard agrees with the cricket engine', () => {
  it('after every ball of 40 innings: score, strike, batters, bowler, partnership', () => {
    let compared = 0;
    const extras = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const game = innings(seed);
      for (const ball of game.balls) {
        const before = game.snaps[ball.seq - 1];
        const after = game.snaps[ball.seq];
        if (before === undefined || after === undefined) throw new Error('missing snapshot');
        const got = advanceBoard(before, ball);
        const where = `seed ${String(seed)} seq ${String(ball.seq)} ${ball.outcome}`;
        expect(got.score, where).toEqual(after.score);
        // A wicket brings in someone the ball does not name; the snapshot supplies them.
        if (ball.wicket !== null) continue;
        expect(got.batters, where).toEqual(after.batters);
        expect(got.partnership, where).toEqual(after.partnership);
        // Maidens are only known when the over ends, which also re-reads the snapshot.
        const over = ball.score.legalBalls % 6 === 0;
        const before1 = before.bowler?.id === ball.bowler.id;
        if (before1 && !over) expect(got.bowler, where).toEqual(after.bowler);
        if (ball.extra !== null) extras.add(ball.outcome);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(3000);
    // The odd ones that make the batters change ends are really in the sample.
    expect([...extras]).toEqual(expect.arrayContaining(['WD', 'WD+1', 'NB', 'NB+1', 'B1', 'LB1']));
  });

  it('leaves another innings or match to the snapshot', () => {
    const ball = balls[10];
    if (ball === undefined) throw new Error('short innings');
    expect(advanceBoard(snap(10), { ...ball, innings: 2 })).toBe(snap(10));
    expect(advanceBoard(snap(10), { ...ball, cycle: 2 })).toBe(snap(10));
  });
});

describe('applyBalls', () => {
  it('ignores repeats, sorts, and keeps every ball once', () => {
    const start = fromSnapshot(snap(20));
    const { state, applied, held } = applyBalls(start, [
      ...balls.slice(22, 30).reverse(),
      ...balls.slice(15, 25),
    ]);
    expect(seqs(applied)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
    expect(held).toEqual([]);
    expect(state.feedSeq).toBe(30);
    expect(state.board.score).toEqual(snap(30).score);
    const again = applyBalls(state, balls.slice(0, 30));
    expect(again.applied).toEqual([]);
    expect(again.state).toBe(state);
  });

  it('never jumps a gap: later balls are held until the missing one arrives', () => {
    const start = fromSnapshot(snap(5));
    const first = applyBalls(start, [...balls.slice(5, 7), ...balls.slice(8, 10)]);
    expect(first.state.feedSeq).toBe(7);
    expect(seqs(first.held)).toEqual([9, 10]);
    const filled = applyBalls(first.state, [...first.held, ...balls.slice(7, 9)]);
    expect(seqs(filled.state.feed)).toEqual([6, 7, 8, 9, 10]);
    expect(filled.held).toEqual([]);
  });
});

describe('snapshots and history', () => {
  it('a newer snapshot keeps balls that came after it, an older one is ignored', () => {
    const { state } = applyBalls(fromSnapshot(snap(20)), balls.slice(20, 26));
    const merged = applySnapshot(state, snap(24));
    expect(merged.board.asOfSeq).toBe(26);
    expect(merged.board.score).toEqual(snap(26).score);
    const ahead = applySnapshot(state, snap(28));
    expect(ahead.board.asOfSeq).toBe(28);
    // Balls 27 and 28 still go to the feed, without being counted twice on the board.
    const caught = applyBalls(ahead, balls.slice(26, 28)).state;
    expect(caught.board).toEqual(snap(28));
    expect(caught.feed.at(-1)?.seq).toBe(28);
  });

  it('history goes in front of the feed without changing the score', () => {
    const start = fromSnapshot(snap(20));
    const withHistory = prependHistory(start, balls.slice(0, 20));
    expect(seqs(withHistory.feed)).toEqual(seqs(balls.slice(0, 20)));
    expect(withHistory.board).toBe(start.board);
    expect(prependHistory(withHistory, balls.slice(5, 15))).toBe(withHistory);
    expect(thisOver(withHistory.feed).every((b) => b.over === balls[19]?.over)).toBe(true);
    expect(thisOver([])).toEqual([]);
  });

  it('late news about the open prediction window never replaces newer news', () => {
    const w = { cycle: 1, innings: 1 as const, over: 5, windowId: 'w5' };
    const newer = applyEligible(fromSnapshot(snap(20)), w, 25);
    expect(applyEligible(newer, null, 24).eligible).toEqual(w);
    expect(applyEligible(newer, null, 26).eligible).toBeNull();
  });
});

describe('commentary', () => {
  const line = { text: 'Four!', source: 'ai' as const };

  it('joins its ball whether it comes after or before it', () => {
    const { state } = applyBalls(fromSnapshot(snap(20)), balls.slice(20, 22));
    const after = applyCommentary(state, 21, line);
    expect(after.feed.map((b) => b.commentary)).toEqual([line, null]);
    const before = applyCommentary(after, 23, line);
    expect(before.feed).toHaveLength(2);
    const joined = applyBalls(before, balls.slice(22, 23)).state;
    expect(joined.feed.at(-1)).toMatchObject({ seq: 23, commentary: line });
    expect(joined.board.score).toEqual(snap(23).score);
  });

  it('knows which recent ball still has no line', () => {
    const { state } = applyBalls(fromSnapshot(snap(20)), balls.slice(20, 30));
    expect(firstWithoutCommentary(state, 4)).toBe(27);
    const done = [27, 28, 29, 30].reduce((s, n) => applyCommentary(s, n, line), state);
    expect(firstWithoutCommentary(done, 4)).toBeNull();
  });
});
