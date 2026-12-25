/** Real matches from the shared engine, in the exact shapes the API sends. */
import { simulateDelivery, startInnings, type BallDTO, type MatchSnapshot } from '@krikbuzz/shared';
import { ballOf, boardOf, practiceTeam as team } from '../../src/live/practice';

export const STREAM = 'stream-1';

const snapshot = (...args: Parameters<typeof boardOf>): MatchSnapshot => ({
  ...boardOf(...args),
  streamInstanceId: STREAM,
});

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
    balls.push(ballOf(r.ball, balls.length + 1, battingTeam.id));
    snaps.push(snapshot(s, balls.length, r.ball.bowlerId));
  }
  return { balls, snaps };
}
