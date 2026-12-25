import { SEED_TEAMS, type BallDTO } from '@krikbuzz/shared';

export type ChipTone = 'dot' | 'run' | 'four' | 'six' | 'wicket' | 'extra';

/** Short text for a delivery: "•", "1", "4", "W", "2wd", "nb", "3lb". */
export function chipOf(ball: BallDTO): { text: string; tone: ChipTone } {
  if (ball.wicket !== null) return { text: 'W', tone: 'wicket' };
  if (ball.boundary === 'four') return { text: '4', tone: 'four' };
  if (ball.boundary === 'six') return { text: '6', tone: 'six' };
  if (ball.extra !== null) {
    const code = { wide: 'wd', no_ball: 'nb', bye: 'b', leg_bye: 'lb' }[ball.extra.type];
    return {
      text: ball.runs.total > 1 ? `${String(ball.runs.total)}${code}` : code,
      tone: 'extra',
    };
  }
  return ball.runs.bat === 0
    ? { text: '•', tone: 'dot' }
    : { text: String(ball.runs.bat), tone: 'run' };
}

/** The part of the server's description after "Bowler to Batter, " and before the score. */
export function happened(ball: BallDTO): string {
  const text = /, (.+?)\. [A-Z]+ \d+\/\d+\.$/.exec(ball.description)?.[1] ?? ball.description;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const teamColor = (short: string): string =>
  SEED_TEAMS.find((t) => t.shortCode === short)?.color ?? 'var(--line)';

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${String(n)} ${n === 1 ? one : many}`;

export const rate = (n: number | null): string => (n === null ? '–' : n.toFixed(2));

export const time = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** "14:05:09", with the day in front when it was not today. */
export const lastUpdated = (at: number): string => {
  const d = new Date(at);
  const day = d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  return d.toDateString() === new Date().toDateString() ? clock(at) : `${day}, ${clock(at)}`;
};

export const clock = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
