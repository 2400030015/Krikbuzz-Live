import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt } from './common.js';
import { balls, innings } from './match.js';

export const aiCommentary = pgTable(
  'ai_commentary',
  {
    ballId: bigint('ball_id', { mode: 'number' })
      .primaryKey()
      .references(() => balls.id),
    streamId: uuid('stream_id').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    text: text('text').notNull(),
    templateId: text('template_id').notNull(),
    source: text('source', { enum: ['ai', 'fallback'] }).notNull(),
    facts: jsonb('facts').notNull(),
    model: text('model'),
    attempts: smallint('attempts').notNull().default(1),
    latencyMs: integer('latency_ms'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ai_commentary_stream_seq_uq').on(t.streamId, t.seq),
    check('ai_commentary_text_len', sql`char_length(${t.text}) BETWEEN 1 AND 200`),
    check('ai_commentary_source', sql`${t.source} IN ('ai','fallback')`),
    check('ai_commentary_model', sql`${t.source} = 'fallback' OR ${t.model} IS NOT NULL`),
    check('ai_commentary_attempts', sql`${t.attempts} >= 0`),
  ],
);

export const inningsSummaries = pgTable(
  'innings_summaries',
  {
    inningsId: uuid('innings_id')
      .primaryKey()
      .references(() => innings.id),
    highlights: jsonb('highlights').notNull(),
    source: text('source', { enum: ['ai', 'fallback'] }).notNull(),
    model: text('model'),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'innings_summaries_three',
      sql`jsonb_typeof(${t.highlights}) = 'array' AND jsonb_array_length(${t.highlights}) = 3`,
    ),
    check('innings_summaries_source', sql`${t.source} IN ('ai','fallback')`),
  ],
);
