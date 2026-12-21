import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { clockTimestamp, createdAt, pkBigserial } from './common.js';
import { matchStreams, matches } from './match.js';
import { users } from './users.js';

/** Per-stream counter row; locked in the publish transaction to allocate a gap-free chat_seq. */
export const chatStreams = pgTable(
  'chat_streams',
  {
    streamId: uuid('stream_id')
      .primaryKey()
      .references(() => matchStreams.id),
    lastChatSeq: bigint('last_chat_seq', { mode: 'number' }).notNull().default(0),
  },
  (t) => [check('chat_streams_last_seq', sql`${t.lastChatSeq} >= 0`)],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: pkBigserial(),
    streamId: uuid('stream_id').notNull(),
    matchId: uuid('match_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    text: text('text').notNull(),
    status: text('status', { enum: ['published', 'blocked'] }).notNull(),
    chatSeq: bigint('chat_seq', { mode: 'number' }),
    idempotencyKey: uuid('idempotency_key'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'chat_messages_match_stream_fk',
      columns: [t.matchId, t.streamId],
      foreignColumns: [matches.id, matches.streamId],
    }),
    unique('chat_messages_stream_seq_uq').on(t.streamId, t.chatSeq),
    unique('chat_messages_user_idem_uq').on(t.userId, t.idempotencyKey),
    check('chat_messages_text_len', sql`char_length(${t.text}) BETWEEN 1 AND 280`),
    check('chat_messages_status', sql`${t.status} IN ('published','blocked')`),
    check(
      'chat_messages_seq_when_published',
      sql`(${t.status} = 'published') = (${t.chatSeq} IS NOT NULL)`,
    ),
    check('chat_messages_seq_positive', sql`${t.chatSeq} IS NULL OR ${t.chatSeq} > 0`),
  ],
);

export const moderationResults = pgTable(
  'moderation_results',
  {
    messageId: bigint('message_id', { mode: 'number' })
      .primaryKey()
      .references(() => chatMessages.id),
    decision: text('decision', { enum: ['allow', 'block'] }).notNull(),
    categories: text('categories')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    source: text('source', { enum: ['lexicon', 'llm', 'fallback'] }).notNull(),
    model: text('model'),
    confidence: real('confidence'),
    latencyMs: integer('latency_ms').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check('moderation_decision', sql`${t.decision} IN ('allow','block')`),
    check('moderation_source', sql`${t.source} IN ('lexicon','llm','fallback')`),
    check(
      'moderation_confidence',
      sql`${t.confidence} IS NULL OR (${t.confidence} >= 0 AND ${t.confidence} <= 1)`,
    ),
    check('moderation_latency', sql`${t.latencyMs} >= 0`),
  ],
);

/** Single authoritative rate-limit store for chat, auth, Ask and predictions (plan §11.2). */
export const rateLimitEvents = pgTable(
  'rate_limit_events',
  {
    id: pkBigserial(),
    key: text('key').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().default(clockTimestamp),
  },
  (t) => [
    index('rate_limit_events_key_at_idx').on(t.key, t.at),
    check('rate_limit_events_key_len', sql`char_length(${t.key}) BETWEEN 1 AND 200`),
  ],
);
