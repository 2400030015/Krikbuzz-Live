import type pg from 'pg';
import type { AskResponse, Score } from '@krikbuzz/shared';
import { formatOvers } from '@krikbuzz/shared';
import {
  currentInnings,
  inningsOf,
  matchFor,
  scoreOfInnings,
  streamByPublicId,
  type InningsView,
} from '../matches/routes.js';
import type { AskContext, Query } from './intents.js';

/**
 * Answers for "Ask the match" (plan §12.4). Every number and name is read by the SQL below in
 * the caller's snapshot, and every sentence is written here. Nothing from the question or the
 * AI is ever placed in an answer.
 */

type Evidence = AskResponse['evidence'][number];
export type Answer = Pick<AskResponse, 'answer' | 'evidence' | 'asOfSeq'>;

const CAN_ASK =
  'You can ask about the score, run rate, top scorer, wickets, sixes, any over, a player, or the runs needed to win.';

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? '' : 's'}`;
const total = (s: Score) => `${String(s.runs)}/${String(s.wickets)}`;
const after = (s: Score) => `${total(s)} after ${s.overs} overs`;

/** `W:caught` and run outs are shown as `W`. */
const shortCode = (code: string) => (/^(W:|RO)/.test(code) ? 'W' : code);

function list(names: string[]): string {
  const shown =
    names.length > 5 ? [...names.slice(0, 4), `${String(names.length - 4)} others`] : names;
  const last = shown.at(-1) ?? '';
  return shown.length < 2 ? last : `${shown.slice(0, -1).join(', ')} and ${last}`;
}

/** Teams and players of the match being played, read before the question is understood. */
export async function loadContext(pool: pg.Pool, publicId: string): Promise<AskContext> {
  const c = await pool.connect();
  try {
    const m = await matchFor(c, await streamByPublicId(c, publicId), undefined);
    const r = await c.query<{
      name: string;
      short_code: string;
      innings: 1 | 2;
      players: { id: string; name: string; short: string }[];
    }>(
      `SELECT t.name, t.short_code, CASE WHEN t.id = m.batting_first_id THEN 1 ELSE 2 END AS innings,
              (SELECT json_agg(json_build_object('id', p.id, 'name', p.name, 'short', p.short_name)
                               ORDER BY p.batting_order) FROM players p WHERE p.team_id = t.id) AS players
         FROM matches m JOIN teams t ON t.id IN (m.team_a_id, m.team_b_id)
        WHERE m.id = $1 ORDER BY innings`,
      [m.id],
    );
    return {
      matchId: m.id,
      teams: r.rows.map((t) => ({ name: t.name, short: t.short_code, innings: t.innings })),
      players: r.rows.flatMap((t) => t.players),
    };
  } finally {
    c.release();
  }
}

/** Every row that shares first place, so a tie is never hidden. */
async function leaders(
  c: pg.ClientBase,
  what: 'runs' | 'sixes' | 'fours' | 'wickets',
  inningsIds: string[],
) {
  const [table, detail, mine] =
    what === 'wickets'
      ? ['bowling_stats', 's.runs_conceded', 'b.bowler_id = x.player_id AND b.bowler_credited']
      : [
          'batting_stats',
          's.balls',
          what === 'runs'
            ? 'b.batter_id = x.player_id AND b.runs_bat > 0'
            : `b.batter_id = x.player_id AND b.runs_bat = ${what === 'sixes' ? '6' : '4'}`,
        ];
  const r = await c.query<{
    name: string;
    team: string;
    value: number;
    detail: number;
    total: number;
    seqs: number[];
  }>(
    `SELECT x.name, x.team, x.value, x.detail, x.total,
            ARRAY(SELECT b.seq::int FROM balls b WHERE b.innings_id = x.innings_id AND ${mine} ORDER BY b.seq) AS seqs
       FROM (SELECT s.innings_id, s.player_id, p.short_name AS name, t.short_code AS team,
                    s.${what} AS value, ${detail} AS detail,
                    sum(s.${what}) OVER ()::int AS total,
                    rank() OVER (ORDER BY s.${what} DESC) AS rank
               FROM ${table} s JOIN players p ON p.id = s.player_id JOIN teams t ON t.id = p.team_id
              WHERE s.innings_id = ANY($1::uuid[]) AND s.${what} > 0) x
      WHERE x.rank = 1 ORDER BY x.detail, x.name`,
    [inningsIds],
  );
  return r.rows.map((x) => ({ ...x, who: `${x.name} (${x.team})` }));
}

interface OverRow {
  innings_id: string;
  over_index: number;
  legal: number;
  runs: number;
  wickets: number;
  bowler: string;
  codes: string[];
  seqs: number[];
}

/** Overs of the match, newest first. */
async function overs(c: pg.ClientBase, matchId: string): Promise<OverRow[]> {
  const r = await c.query<OverRow>(
    `SELECT b.innings_id, b.over_index, count(*) FILTER (WHERE b.is_legal)::int AS legal,
            sum(b.total_runs)::int AS runs, count(*) FILTER (WHERE b.is_wicket)::int AS wickets,
            min(p.short_name) AS bowler, array_agg(b.outcome_code ORDER BY b.seq) AS codes,
            array_agg(b.seq::int ORDER BY b.seq) AS seqs
       FROM balls b JOIN players p ON p.id = b.bowler_id
      WHERE b.match_id = $1 GROUP BY b.innings_id, b.over_index ORDER BY max(b.seq) DESC`,
    [matchId],
  );
  return r.rows;
}

export async function answerQuery(c: pg.ClientBase, publicId: string, q: Query): Promise<Answer> {
  const stream = await streamByPublicId(c, publicId);
  const m = await matchFor(c, stream, undefined);
  const all = await inningsOf(c, m.id);
  const cur = currentInnings(all);
  const reply = (answer: string, evidence: Evidence[] = []): Answer => ({
    answer,
    evidence,
    asOfSeq: stream.last_seq,
  });

  if (q.intent === 'unsupported')
    return reply(`I can't answer that from this match's data. ${CAN_ASK}`);
  if (q.intent === 'future') {
    return reply(`I can't tell the future. I only know the balls already bowled. ${CAN_ASK}`);
  }

  const chosen = q.innings === null ? undefined : all.find((i) => i.innings_no === q.innings);
  if (q.innings !== null && chosen === undefined) {
    return reply('The second innings has not started yet.');
  }
  const inn = chosen ?? cur;
  const s = scoreOfInnings(inn);
  const scoreFact = (i: InningsView): Evidence => {
    const x = scoreOfInnings(i);
    return { label: `${i.bat_short} score`, value: `${total(x)} (${x.overs} ov)`, seqs: [] };
  };
  const scope = q.innings === null ? '' : ` in the ${q.innings === 1 ? 'first' : 'second'} innings`;
  const ids = chosen === undefined ? all.map((i) => i.id) : [chosen.id];

  const required = (i: InningsView): string => {
    const x = scoreOfInnings(i);
    return `${i.bat_name} need ${plural(x.required ?? 0, 'run')} from ${plural(x.ballsRemaining, 'ball')} to win`;
  };
  const describeOver = (o: OverRow | undefined, lead: string): Answer => {
    if (o === undefined) return reply('No over has been bowled yet.');
    const team = all.find((i) => i.id === o.innings_id)?.bat_name ?? '';
    const n = String(o.over_index + 1);
    const wickets = o.wickets === 0 ? '' : ` and ${plural(o.wickets, 'wicket')}`;
    return reply(
      `${lead} Over ${n} of the ${team} innings, bowled by ${o.bowler}: ${plural(o.runs, 'run')}${wickets}.`.trim(),
      [{ label: `Over ${n}`, value: o.codes.map(shortCode).join(' '), seqs: o.seqs }],
    );
  };

  switch (q.intent) {
    case 'score': {
      const first = all.find((i) => i.innings_no === 1);
      const rows = chosen === undefined ? all : [chosen];
      if (inn.status === 'completed') {
        return reply(`${inn.bat_name} finished on ${after(s)}.`, rows.map(scoreFact));
      }
      const chase = inn.innings_no === 2 && first !== undefined ? ` ${required(inn)}.` : '';
      const left =
        chase === '' ? ` ${plural(s.ballsRemaining, 'ball')} left in the innings.` : chase;
      return reply(`${inn.bat_name} are ${after(s)}.${left}`, rows.map(scoreFact));
    }
    case 'run_rate': {
      if (s.legalBalls === 0) return reply('No run rate yet: the innings has only just started.');
      const chasing = inn.innings_no === 2 && inn.status === 'live' && s.rrr !== null;
      const need = chasing ? ` They need ${(s.rrr ?? 0).toFixed(2)} an over to win.` : '';
      const verb = inn.status === 'live' ? 'are scoring' : 'scored';
      return reply(`${inn.bat_name} ${verb} at ${s.crr.toFixed(2)} runs an over.${need}`, [
        scoreFact(inn),
        ...(chasing
          ? [
              {
                label: 'Needed',
                value: `${String(s.required)} off ${String(s.ballsRemaining)}`,
                seqs: [],
              },
            ]
          : []),
      ]);
    }
    case 'top_scorer': {
      const top = await leaders(c, 'runs', ids);
      const [a] = top;
      if (a === undefined) return reply(`Nobody has scored a run off the bat${scope} yet.`);
      const evidence = top.map((x) => ({
        label: x.who,
        value: `${String(x.value)} (${String(x.detail)})`,
        seqs: x.seqs,
      }));
      return top.length === 1
        ? reply(
            `${a.who} is the top scorer${scope} with ${plural(a.value, 'run')} from ${plural(a.detail, 'ball')}.`,
            evidence,
          )
        : reply(
            `${list(top.map((x) => x.who))} are level as top scorers${scope} with ${plural(a.value, 'run')} each.`,
            evidence,
          );
    }
    case 'top_wicket_taker': {
      const top = await leaders(c, 'wickets', ids);
      const [a] = top;
      if (a === undefined) return reply(`No bowler has taken a wicket${scope} yet.`);
      const evidence = top.map((x) => ({
        label: x.who,
        value: `${String(x.value)}/${String(x.detail)}`,
        seqs: x.seqs,
      }));
      return top.length === 1
        ? reply(
            `${a.who} has the most wickets${scope}: ${String(a.value)} for ${plural(a.detail, 'run')}.`,
            evidence,
          )
        : reply(
            `${list(top.map((x) => x.who))} are level with ${plural(a.value, 'wicket')} each, the most${scope}.`,
            evidence,
          );
    }
    case 'most_sixes':
    case 'most_fours': {
      const what = q.intent === 'most_sixes' ? 'sixes' : 'fours';
      const top = await leaders(c, what, ids);
      const [a] = top;
      if (a === undefined) return reply(`No ${what} have been hit${scope} yet.`);
      const count = (n: number) =>
        plural(n, what === 'sixes' ? 'six' : 'four').replace(/xs$/, 'xes');
      const evidence = top.map((x) => ({ label: x.who, value: count(x.value), seqs: x.seqs }));
      const every =
        a.total === 1
          ? `That is the only one${scope}.`
          : `There have been ${String(a.total)}${scope} in all.`;
      return top.length === 1
        ? reply(`${a.who} has hit the most ${what}: ${String(a.value)}. ${every}`, evidence)
        : reply(
            `${list(top.map((x) => x.who))} are level with ${count(a.value)} each. ${every}`,
            evidence,
          );
    }
    case 'wickets': {
      const r = await c.query<{
        seq: number;
        out: string;
        runs: number;
        kind: string;
        bowler: string | null;
      }>(
        `SELECT b.seq, p.short_name AS out, bs.runs, b.wicket_kind AS kind,
                CASE WHEN b.bowler_credited THEN bw.short_name END AS bowler
           FROM balls b JOIN players p ON p.id = b.dismissed_id JOIN players bw ON bw.id = b.bowler_id
           JOIN batting_stats bs ON bs.innings_id = b.innings_id AND bs.player_id = b.dismissed_id
          WHERE b.innings_id = $1 AND b.is_wicket ORDER BY b.seq`,
        [inn.id],
      );
      const last = r.rows.at(-1);
      if (last === undefined)
        return reply(`${inn.bat_name} have not lost a wicket.`, [scoreFact(inn)]);
      const how = `${last.kind.replace('_', ' ')}${last.bowler === null ? '' : ` off ${last.bowler}`}`;
      return reply(
        `${inn.bat_name} have lost ${plural(r.rows.length, 'wicket')}. The last was ${last.out} for ${String(last.runs)}, ${how}.`,
        [{ ...scoreFact(inn), seqs: r.rows.map((x) => x.seq) }],
      );
    }
    case 'previous_over':
    case 'this_over': {
      const [newest, before] = await overs(c, m.id);
      const running =
        newest !== undefined &&
        newest.innings_id === cur.id &&
        cur.status === 'live' &&
        newest.legal < 6;
      if (q.intent === 'this_over') {
        return running
          ? describeOver(newest, 'So far:')
          : describeOver(newest, 'The next over has not started.');
      }
      if (running && before === undefined) return reply('The first over is still being bowled.');
      return describeOver(running ? before : newest, '');
    }
    case 'over': {
      const o = (await overs(c, m.id)).find(
        (x) => x.innings_id === inn.id && x.over_index + 1 === q.over,
      );
      if (o !== undefined) return describeOver(o, '');
      return reply(`Over ${String(q.over)} of the ${inn.bat_name} innings has not been bowled.`, [
        scoreFact(inn),
      ]);
    }
    case 'required': {
      if (cur.innings_no === 1) {
        const x = scoreOfInnings(cur);
        return reply(
          `There is no target yet. ${cur.bat_name} are batting first and are ${after(x)}.`,
          [scoreFact(cur)],
        );
      }
      const x = scoreOfInnings(cur);
      const pace = x.rrr === null ? '' : `, ${x.rrr.toFixed(2)} an over`;
      return reply(
        `${required(cur)}${pace}. The target is ${String(x.target)}.`,
        all.map(scoreFact),
      );
    }
    case 'partnership': {
      const r = await c.query<{ name: string }>(
        `SELECT short_name AS name FROM players WHERE id = ANY($1::uuid[]) ORDER BY batting_order`,
        [[cur.striker_id, cur.non_striker_id].filter((id) => id !== null)],
      );
      const value = `${String(cur.partnership_runs)} (${String(cur.partnership_balls)})`;
      return reply(
        `${list(r.rows.map((x) => x.name))} have put on ${plural(cur.partnership_runs, 'run')} from ${plural(cur.partnership_balls, 'ball')}.`,
        [{ label: 'Partnership', value, seqs: [] }],
      );
    }
    case 'extras': {
      const n = inn.wides + inn.no_balls + inn.byes + inn.leg_byes;
      return reply(`${inn.bat_name} have been given ${plural(n, 'extra run')}.`, [
        { label: 'Wides', value: String(inn.wides), seqs: [] },
        { label: 'No-balls', value: String(inn.no_balls), seqs: [] },
        { label: 'Byes', value: String(inn.byes), seqs: [] },
        { label: 'Leg byes', value: String(inn.leg_byes), seqs: [] },
      ]);
    }
    case 'result': {
      // The next match starts as soon as one ends, so "who won" is usually about the last one.
      const r = await c.query<{ result_text: string }>(
        `SELECT result_text FROM matches WHERE stream_id = $1 AND cycle_no = $2`,
        [stream.id, m.cycle_no - 1],
      );
      const before = r.rows[0]?.result_text;
      const last = before === undefined ? '' : ` In the match before this one, ${before}.`;
      return reply(
        `This match is still being played. ${cur.bat_name} are ${after(scoreOfInnings(cur))}.${last}`,
        all.map(scoreFact),
      );
    }
    case 'player': {
      const [p] = q.players;
      if (p === undefined) return reply(`I can't find that player in this match. ${CAN_ASK}`);
      if (q.players.length > 1) {
        return reply(
          `More than one player matches: ${list(q.players.map((x) => x.name))}. Ask with the full name.`,
        );
      }
      const ofMatch = all.map((i) => i.id);
      const bat = await c.query<{
        runs: number;
        balls: number;
        fours: number;
        sixes: number;
        is_out: boolean;
      }>(
        `SELECT runs, balls, fours, sixes, is_out FROM batting_stats
          WHERE player_id = $1 AND innings_id = ANY($2::uuid[])`,
        [p.id, ofMatch],
      );
      const bowl = await c.query<{ legal_balls: number; runs: number; wickets: number }>(
        `SELECT legal_balls, runs_conceded AS runs, wickets FROM bowling_stats
          WHERE player_id = $1 AND innings_id = ANY($2::uuid[])`,
        [p.id, ofMatch],
      );
      const [b] = bat.rows;
      const [w] = bowl.rows;
      const parts: string[] = [];
      const evidence: Evidence[] = [];
      if (b !== undefined) {
        const state = b.is_out ? 'and is out' : 'and is not out';
        parts.push(`has scored ${plural(b.runs, 'run')} from ${plural(b.balls, 'ball')} ${state}`);
        const value = `${String(b.runs)} (${String(b.balls)}), ${String(b.fours)}x4, ${String(b.sixes)}x6`;
        evidence.push({ label: 'Batting', value, seqs: [] });
      }
      if (w !== undefined) {
        const figures = `${String(w.wickets)}/${String(w.runs)}`;
        parts.push(
          `has taken ${plural(w.wickets, 'wicket')} for ${plural(w.runs, 'run')} in ${formatOvers(w.legal_balls)} overs`,
        );
        evidence.push({
          label: 'Bowling',
          value: `${figures} (${formatOvers(w.legal_balls)} ov)`,
          seqs: [],
        });
      }
      if (parts.length === 0) return reply(`${p.name} has not batted or bowled in this match yet.`);
      return reply(
        `${p.name} ${parts.join('. They also ').replace('They also has', 'They have also')}.`,
        evidence,
      );
    }
  }
}
