import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, pkBigserial, pkUuid } from './common.js';
import { matchStreams } from './match.js';
import { users } from './users.js';

/** Transactional outbox with leased claims (plan §12.7). */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: pkBigserial(),
    type: text('type').notNull(),
    dedupeKey: text('dedupe_key').notNull().unique(),
    payload: jsonb('payload').notNull(),
    status: text('status', { enum: ['pending', 'leased', 'done', 'dead'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    leasedBy: text('leased_by'),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: createdAt(),
  },
  (t) => [
    index('outbox_claimable_idx')
      .on(t.availableAt)
      .where(sql`${t.status} IN ('pending','leased')`),
    check('outbox_status', sql`${t.status} IN ('pending','leased','done','dead')`),
    check('outbox_attempts', sql`${t.attempts} >= 0`),
    check(
      'outbox_lease_shape',
      sql`(${t.status} = 'leased') = (${t.leaseToken} IS NOT NULL AND ${t.leaseUntil} IS NOT NULL AND ${t.leasedBy} IS NOT NULL)`,
    ),
  ],
);

/** Publication audit (written asynchronously, never on the critical path). */
export const ballPublications = pgTable(
  'ball_publications',
  {
    streamId: uuid('stream_id')
      .notNull()
      .references(() => matchStreams.id),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    instanceId: text('instance_id').notNull(),
    committedAt: timestamp('committed_at', { withTimezone: true }).notNull(),
    publishedLocalAt: timestamp('published_local_at', { withTimezone: true }).notNull(),
    publishedRedisAt: timestamp('published_redis_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: 'ball_publications_pk', columns: [t.streamId, t.seq] }),
    check('ball_publications_seq', sql`${t.seq} > 0`),
  ],
);

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: pkUuid(),
    userId: uuid('user_id').references(() => users.id),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    failureCount: integer('failure_count').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    check('push_endpoint_https', sql`${t.endpoint} LIKE 'https://%'`),
    check('push_endpoint_len', sql`char_length(${t.endpoint}) <= 1024`),
    check('push_failure_count', sql`${t.failureCount} >= 0`),
  ],
);

export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    id: pkBigserial(),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    action: text('action').notNull(),
    target: text('target'),
    details: jsonb('details')
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    index('admin_audit_log_created_idx').on(t.createdAt),
    check('admin_audit_action', sql`char_length(${t.action}) BETWEEN 1 AND 64`),
  ],
);
