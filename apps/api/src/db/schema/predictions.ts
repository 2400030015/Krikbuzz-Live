import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, pkUuid } from './common.js';
import { matches, overs } from './match.js';
import { users } from './users.js';

export const predictions = pgTable(
  'predictions',
  {
    id: pkUuid(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    matchId: uuid('match_id').notNull(),
    overId: uuid('over_id').notNull(),
    inningsNo: smallint('innings_no').notNull(),
    overIndex: smallint('over_index').notNull(),
    bucket: text('bucket', { enum: ['0-5', '6-10', '11+'] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('predictions_user_over_uq').on(t.userId, t.overId),
    foreignKey({
      name: 'predictions_over_match_fk',
      columns: [t.overId, t.matchId],
      foreignColumns: [overs.id, overs.matchId],
    }),
    index('predictions_over_idx').on(t.overId),
    check('predictions_bucket', sql`${t.bucket} IN ('0-5','6-10','11+')`),
    check('predictions_innings_no', sql`${t.inningsNo} IN (1, 2)`),
    check('predictions_over_index', sql`${t.overIndex} BETWEEN 0 AND 19`),
  ],
);

/** Exactly one result per prediction (PK = prediction_id). */
export const predictionResults = pgTable(
  'prediction_results',
  {
    predictionId: uuid('prediction_id')
      .primaryKey()
      .references(() => predictions.id),
    actualRuns: smallint('actual_runs'),
    actualBucket: text('actual_bucket', { enum: ['0-5', '6-10', '11+'] }),
    points: smallint('points').notNull(),
    outcome: text('outcome', { enum: ['exact', 'adjacent', 'miss', 'void'] }).notNull(),
    settledAt: timestamp('settled_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('prediction_results_points', sql`${t.points} IN (0, 3, 10)`),
    check(
      'prediction_results_outcome_points',
      sql`(${t.outcome} = 'exact' AND ${t.points} = 10) OR (${t.outcome} = 'adjacent' AND ${t.points} = 3)
        OR (${t.outcome} IN ('miss','void') AND ${t.points} = 0)`,
    ),
    check(
      'prediction_results_void_shape',
      sql`(${t.outcome} = 'void') = (${t.actualRuns} IS NULL AND ${t.actualBucket} IS NULL)`,
    ),
    check('prediction_results_runs', sql`${t.actualRuns} IS NULL OR ${t.actualRuns} >= 0`),
  ],
);

export const leaderboardEntries = pgTable(
  'leaderboard_entries',
  {
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    points: integer('points').notNull().default(0),
    exactCount: integer('exact_count').notNull().default(0),
    adjacentCount: integer('adjacent_count').notNull().default(0),
    settledCount: integer('settled_count').notNull().default(0),
    lastScoredSeq: bigint('last_scored_seq', { mode: 'number' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'leaderboard_entries_pk', columns: [t.matchId, t.userId] }),
    index('leaderboard_rank_idx').on(
      t.matchId,
      t.points.desc(),
      t.exactCount.desc(),
      t.lastScoredSeq.asc(),
    ),
    check(
      'leaderboard_counts',
      sql`${t.points} >= 0 AND ${t.exactCount} >= 0 AND ${t.adjacentCount} >= 0
        AND ${t.settledCount} >= ${t.exactCount} + ${t.adjacentCount}`,
    ),
    check(
      'leaderboard_points_consistent',
      sql`${t.points} = 10 * ${t.exactCount} + 3 * ${t.adjacentCount}`,
    ),
  ],
);
