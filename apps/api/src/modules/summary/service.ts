import { z } from 'zod';
import type pg from 'pg';
import {
  formatOvers,
  type InningsSummary,
  type NonBallEvent,
  type SummaryResponse,
} from '@krikbuzz/shared';
import type { AiGateway } from '../ai/gateway.js';
import type { CommittedDelivery } from '../sim/commit.js';
import { highlightsOf, loadSummaryInnings, type Highlight } from './facts.js';

const DEADLINE_MS = 8_000;
const ChoiceSchema = z.object({ ids: z.array(z.string()) });

const SYSTEM = `You are the editor of a live cricket page. An innings has just ended.
"facts" lists true sentences about it by id. Choose the three that together tell its story best,
most important first, and avoid two that say nearly the same. You never write text.
Return exactly three different ids from the list.`;

/** The AI's three, or null when it did not return three different ids we offered. */
export function pick(facts: Highlight[], ids: string[]): Highlight[] | null {
  const chosen = [...new Set(ids)].flatMap((id) => facts.filter((f) => f.id === id));
  return ids.length === 3 && chosen.length === 3 ? chosen : null;
}

/**
 * The summary of an innings that just ended. The server finds the facts and writes the
 * sentences; the AI only chooses three, so it cannot state a wrong number.
 * Returns the event to send, or null when this innings already had its summary.
 */
export async function summariseInnings(
  pool: pg.Pool,
  gateway: AiGateway,
  d: CommittedDelivery,
  publicId: string,
  watched: boolean,
): Promise<NonBallEvent | null> {
  const innings = await loadSummaryInnings(pool, d.inningsId);
  const facts = highlightsOf(innings);
  let chosen = facts.slice(0, 3);
  let model: string | null = null;
  if (watched && gateway.available('summary')) {
    const r = await gateway.run('summary', {
      system: SYSTEM,
      user: JSON.stringify({ facts: Object.fromEntries(facts.map((f) => [f.id, f.text])) }),
      schema: ChoiceSchema,
      maxOutputTokens: 100,
      temperature: 0.4,
      deadlineMs: DEADLINE_MS,
    });
    const picked = r.ok ? pick(facts, r.data.ids) : null;
    if (r.ok && picked !== null) {
      chosen = picked;
      model = r.model;
    }
  }
  const highlights = chosen.map(({ text, evidenceSeqs }) => ({ text, evidenceSeqs }));
  const source = model === null ? 'fallback' : 'ai';
  const saved = await pool.query(
    `INSERT INTO innings_summaries (innings_id, highlights, source, model)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [d.inningsId, JSON.stringify(highlights), source, model],
  );
  if (saved.rowCount !== 1) return null;
  return {
    type: 'innings_summary',
    id: `is:${String(d.cycleNo)}:${String(innings.innings)}`,
    matchId: publicId,
    cycle: d.cycleNo,
    innings: innings.innings,
    highlights,
    source,
  };
}

/** The most recent summary of a stream, also from the match before. */
export async function latestSummary(pool: pg.Pool, streamId: string): Promise<SummaryResponse> {
  const r = await pool.query<
    Pick<InningsSummary, 'cycle' | 'innings' | 'runs' | 'wickets' | 'highlights' | 'source'> & {
      legal_balls: number;
      name: string;
      short: string;
    }
  >(
    `SELECT m.cycle_no AS cycle, i.innings_no AS innings, i.runs, i.wickets, i.legal_balls,
            t.name, t.short_code AS short, x.highlights, x.source
       FROM matches m JOIN innings i ON i.match_id = m.id
       JOIN innings_summaries x ON x.innings_id = i.id
       JOIN teams t ON t.id = i.batting_team_id
      WHERE m.stream_id = $1 ORDER BY m.cycle_no DESC, i.innings_no DESC LIMIT 1`,
    [streamId],
  );
  const row = r.rows[0];
  if (row === undefined) return { summary: null };
  const { name, short, legal_balls, ...rest } = row;
  return { summary: { ...rest, team: { name, short }, overs: formatOvers(legal_balls) } };
}
