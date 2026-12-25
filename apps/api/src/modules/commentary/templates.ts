import type { CommentaryEvent, CommentaryFacts } from './facts.js';

/**
 * The reviewed commentary library (plan §12.2). Every sentence is written here and filled
 * from stored facts; the AI only picks ids. Nothing may mention what the data does not hold:
 * no shot, line, length, field position, weather or crowd.
 */
interface Line {
  id: string;
  /** Extra condition, checked by the server before the line is offered and again before use. */
  when?: (f: CommentaryFacts) => boolean;
  text: (f: CommentaryFacts) => string;
}

const n = (count: number, one: string) => `${String(count)} ${one}${count === 1 ? '' : 's'}`;
const out = (f: CommentaryFacts) => f.playerOut ?? f.batter;
const score = (f: CommentaryFacts) => `${String(f.score.runs)}/${String(f.score.wickets)}`;
const figures = (f: CommentaryFacts) => `${String(f.bowlerWickets)}/${String(f.bowlerRuns)}`;
const made = (f: CommentaryFacts) => `${String(f.batterRuns)} off ${String(f.batterBalls)}`;

const LINES: Record<CommentaryEvent, Line[]> = {
  dot: [
    { id: 'dot.none', text: (f) => `${f.bowler} gives nothing away to ${f.batter}.` },
    { id: 'dot.quiet', text: (f) => `No run. ${f.batter} stays on ${String(f.batterRuns)}.` },
    { id: 'dot.bowler', text: (f) => `A dot ball for ${f.bowler}.` },
    {
      id: 'dot.pressure',
      when: (f) => f.innings === 2 && (f.required ?? 0) > f.ballsLeft,
      text: () => 'No run, and dot balls hurt in a chase like this.',
    },
  ],
  single: [
    { id: 'single.rotate', text: (f) => `${f.batter} takes a single.` },
    { id: 'single.moves', text: (f) => `One run, and ${f.batter} moves to ${made(f)}.` },
    { id: 'single.total', text: (f) => `Just the one. ${f.battingShort} are ${score(f)}.` },
  ],
  two: [
    { id: 'two.back', text: (f) => `${f.batter} comes back for the second.` },
    { id: 'two.moves', text: (f) => `Two more for ${f.batter}, now ${made(f)}.` },
    { id: 'two.total', text: (f) => `Two runs take ${f.battingShort} to ${score(f)}.` },
  ],
  three: [
    { id: 'three.run', text: (f) => `They run three! ${f.batter} is now ${made(f)}.` },
    {
      id: 'three.total',
      text: (f) => `Three runs, all of them run. ${f.battingShort} ${score(f)}.`,
    },
    { id: 'three.work', text: (f) => `Good running brings ${f.batter} three.` },
  ],
  four: [
    { id: 'four.boundary', text: (f) => `Four! ${f.batter} finds the boundary off ${f.bowler}.` },
    { id: 'four.moves', text: (f) => `Four runs! ${f.batter} moves to ${made(f)}.` },
    { id: 'four.total', text: (f) => `That is a boundary, and ${f.battingShort} are ${score(f)}.` },
    {
      id: 'four.freehit',
      when: (f) => f.freeHit,
      text: (f) => `Four off the free hit! ${f.batter} makes ${f.bowler} pay.`,
    },
  ],
  six: [
    { id: 'six.big', text: (f) => `SIX! ${f.batter} clears the rope off ${f.bowler}.` },
    { id: 'six.moves', text: (f) => `Six more! ${f.batter} is up to ${made(f)}.` },
    { id: 'six.total', text: (f) => `That is six, and ${f.battingShort} jump to ${score(f)}.` },
    {
      id: 'six.freehit',
      when: (f) => f.freeHit,
      text: (f) => `The free hit goes for six! ${f.batter} takes full advantage.`,
    },
  ],
  wide: [
    {
      id: 'wide.one',
      when: (f) => f.total === 1,
      text: (f) => `Wide. ${f.bowler} has to bowl it again.`,
    },
    {
      id: 'wide.gift',
      when: (f) => f.total === 1,
      text: (f) => `A wide gives ${f.battingShort} a free run.`,
    },
    {
      id: 'wide.more',
      when: (f) => f.total > 1,
      text: (f) => `Wide, and it costs ${f.bowler} ${n(f.total, 'run')} in all.`,
    },
    {
      id: 'wide.extra',
      when: (f) => f.total > 1,
      text: (f) => `${n(f.total, 'run')} from the wide, and ${f.battingShort} are ${score(f)}.`,
    },
  ],
  no_ball: [
    { id: 'noball.plain', when: (f) => f.bat === 0, text: (f) => `No-ball from ${f.bowler}.` },
    {
      id: 'noball.gift',
      when: (f) => f.bat === 0,
      text: (f) => `${f.bowler} bowls a no-ball, and that is a free run.`,
    },
    {
      id: 'noball.hit',
      when: (f) => f.bat > 0,
      text: (f) =>
        `No-ball, and ${f.batter} takes ${String(f.bat)} off it: ${String(f.total)} in all.`,
    },
    {
      id: 'noball.costly',
      when: (f) => f.bat > 0,
      text: (f) => `A costly no-ball: ${n(f.total, 'run')} to ${f.battingShort}.`,
    },
  ],
  bye: [
    { id: 'bye.runs', text: (f) => `They take ${n(f.total, 'bye')}.` },
    { id: 'bye.total', text: (f) => `${n(f.total, 'bye')} added. ${f.battingShort} ${score(f)}.` },
    { id: 'bye.extra', text: (f) => `Nobody stops it: ${n(f.total, 'bye')}.` },
  ],
  leg_bye: [
    { id: 'legbye.runs', text: (f) => `They take ${n(f.total, 'leg-bye')}.` },
    {
      id: 'legbye.total',
      text: (f) => `${n(f.total, 'leg-bye')} added. ${f.battingShort} ${score(f)}.`,
    },
    { id: 'legbye.pad', text: (f) => `Off the body for ${n(f.total, 'leg-bye')}.` },
  ],
  bowled: [
    { id: 'bowled.through', text: (f) => `Bowled! ${f.bowler} gets through ${out(f)}.` },
    {
      id: 'bowled.stumps',
      text: (f) => `${f.bowler} hits the stumps! ${out(f)} goes for ${String(f.batterRuns)}.`,
    },
    { id: 'bowled.gone', text: (f) => `Clean bowled! ${out(f)} made ${made(f)}.` },
  ],
  caught: [
    {
      id: 'caught.taken',
      when: (f) => f.fielder !== null,
      text: (f) =>
        `Caught! ${f.fielder ?? ''} takes it and ${out(f)} is out for ${String(f.batterRuns)}.`,
    },
    {
      id: 'caught.bowler',
      text: (f) => `${f.bowler} strikes! ${out(f)} is caught for ${String(f.batterRuns)}.`,
    },
    { id: 'caught.gone', text: (f) => `In the air and taken! ${out(f)} made ${made(f)}.` },
  ],
  lbw: [
    { id: 'lbw.given', text: (f) => `Given out lbw! ${out(f)} goes for ${String(f.batterRuns)}.` },
    { id: 'lbw.trapped', text: (f) => `${f.bowler} traps ${out(f)} lbw.` },
    { id: 'lbw.gone', text: (f) => `Leg before! ${out(f)} made ${made(f)}.` },
  ],
  run_out: [
    { id: 'runout.short', text: (f) => `Run out! ${out(f)} is short of the crease.` },
    {
      id: 'runout.fielder',
      when: (f) => f.fielder !== null,
      text: (f) => `${f.fielder ?? ''} runs out ${out(f)}!`,
    },
    { id: 'runout.mix', text: (f) => `A run out ends the stay of ${out(f)}.` },
  ],
  stumped: [
    {
      id: 'stumped.quick',
      when: (f) => f.fielder !== null,
      text: (f) => `Stumped! ${f.fielder ?? ''} whips off the bails and ${out(f)} is gone.`,
    },
    {
      id: 'stumped.bowler',
      text: (f) => `${f.bowler} has ${out(f)} stumped for ${String(f.batterRuns)}.`,
    },
    {
      id: 'stumped.gone',
      text: (f) => `Out of the crease and stumped! ${out(f)} made ${made(f)}.`,
    },
  ],
};

/** Optional second sentence, most important first: the order the rule-based choice uses. */
const CLAUSES: (Line & { when: (f: CommentaryFacts) => boolean })[] = [
  {
    id: 'end.chase',
    when: (f) => f.end === 'chase_won',
    text: (f) => `${f.battingShort} have won the match!`,
  },
  {
    id: 'end.allout',
    when: (f) => f.end === 'all_out',
    text: (f) => `${f.battingShort} are all out for ${String(f.score.runs)}.`,
  },
  {
    id: 'end.overs',
    when: (f) => f.end === 'overs',
    text: (f) => `The innings ends at ${score(f)}.`,
  },
  {
    id: 'milestone.100',
    when: (f) => f.milestone === 100,
    text: (f) => `That is a century: ${made(f)}!`,
  },
  {
    id: 'milestone.50',
    when: (f) => f.milestone === 50,
    text: (f) => `That brings up the fifty, off ${n(f.batterBalls, 'ball')}!`,
  },
  {
    id: 'bowler.five',
    when: (f) => isBowlersWicket(f) && f.bowlerWickets >= 5,
    text: (f) => `${f.bowler} now has ${figures(f)}. What a spell!`,
  },
  {
    id: 'wickets.quick',
    when: (f) => f.playerOut !== null && f.recentWickets >= 2,
    text: (f) => `That is ${n(f.recentWickets, 'wicket')} in the last 12 balls.`,
  },
  {
    id: 'chase.close',
    when: (f) => f.end === null && f.required !== null && f.ballsLeft <= 24,
    text: (f) => `${f.battingShort} need ${String(f.required)} from ${n(f.ballsLeft, 'ball')}.`,
  },
  {
    id: 'over.maiden',
    when: (f) => f.overDone?.runs === 0 && f.end === null,
    text: () => 'No runs from the over.',
  },
  {
    id: 'over.done',
    when: (f) => f.overDone !== null && f.end === null,
    text: (f) => `${n(f.overDone?.runs ?? 0, 'run')} from over ${String(f.overDone?.number ?? 0)}.`,
  },
  {
    id: 'noball.freehit',
    when: (f) => f.event === 'no_ball' && f.end === null,
    text: () => 'Free hit next.',
  },
  {
    id: 'bowler.figures',
    when: isBowlersWicket,
    text: (f) => `${f.bowler} has ${figures(f)}.`,
  },
];

function isBowlersWicket(f: CommentaryFacts): boolean {
  return f.playerOut !== null && f.event !== 'run_out';
}

export interface Option {
  id: string;
  text: string;
}

const toOption =
  (f: CommentaryFacts) =>
  (l: Line): Option => ({ id: l.id, text: l.text(f) });

/** Lines and second sentences whose conditions hold for this ball, already filled in. */
export function eligible(f: CommentaryFacts): { lines: Option[]; clauses: Option[] } {
  const holds = (l: Line) => l.when?.(f) ?? true;
  return {
    lines: LINES[f.event].filter(holds).map(toOption(f)),
    clauses: CLAUSES.filter(holds).map(toOption(f)),
  };
}

export interface Rendered {
  text: string;
  templateId: string;
}

/**
 * The text for a choice, or null when the choice is not allowed for this ball. This is the
 * check that makes a wrong or made-up AI answer harmless.
 */
export function render(
  f: CommentaryFacts,
  templateId: string,
  clauseId: string | null,
): Rendered | null {
  const { lines, clauses } = eligible(f);
  const line = lines.find((l) => l.id === templateId);
  if (line === undefined) return null;
  if (clauseId === null) return { text: line.text, templateId };
  const clause = clauses.find((c) => c.id === clauseId);
  if (clause === undefined) return null;
  return { text: `${line.text} ${clause.text}`, templateId: `${templateId}+${clauseId}` };
}

/** The rule-based choice: always works, varies the wording from ball to ball. */
export function selectByRule(f: CommentaryFacts): Rendered {
  const { lines, clauses } = eligible(f);
  const line = lines[f.seq % lines.length];
  const chosen = line === undefined ? null : render(f, line.id, clauses[0]?.id ?? null);
  if (chosen === null) throw new Error(`no commentary line for ${f.event}`);
  return chosen;
}
