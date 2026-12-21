import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { clockTimestamp, createdAt, pkBigserial, pkUuid } from './common.js';
import { players, teams } from './teams.js';

/**
 * The always-live public stream (`demo`). `current_match_id` references `matches`
 * through a DEFERRABLE composite FK added in a custom migration (plan §6.2,
 * circular FK), so it is deliberately not declared here.
 */
export const matchStreams = pgTable(
  'match_streams',
  {
    id: pkUuid(),
    publicId: text('public_id').notNull().unique(),
    currentMatchId: uuid('current_match_id'),
    lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
    simulatorEpoch: bigint('simulator_epoch', { mode: 'number' }).notNull().default(0),
    nextCycleNo: integer('next_cycle_no').notNull().default(1),
    streamInstanceId: uuid('stream_instance_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check('match_streams_public_id', sql`${t.publicId} ~ '^[a-z0-9-]{1,32}$'`),
    check('match_streams_last_seq', sql`${t.lastSeq} >= 0`),
    check('match_streams_epoch', sql`${t.simulatorEpoch} >= 0`),
    check('match_streams_next_cycle', sql`${t.nextCycleNo} >= 1`),
  ],
);

/** One row per match cycle. */
export const matches = pgTable(
  'matches',
  {
    id: pkUuid(),
    streamId: uuid('stream_id')
      .notNull()
      .references(() => matchStreams.id),
    cycleNo: integer('cycle_no').notNull(),
    teamAId: uuid('team_a_id')
      .notNull()
      .references(() => teams.id),
    teamBId: uuid('team_b_id')
      .notNull()
      .references(() => teams.id),
    battingFirstId: uuid('batting_first_id')
      .notNull()
      .references(() => teams.id),
    tossWinnerId: uuid('toss_winner_id')
      .notNull()
      .references(() => teams.id),
    seed: bigint('seed', { mode: 'number' }).notNull(),
    status: text('status', { enum: ['live', 'completed'] })
      .notNull()
      .default('live'),
    winnerTeamId: uuid('winner_team_id').references(() => teams.id),
    resultText: text('result_text'),
    winMarginRuns: smallint('win_margin_runs'),
    winMarginWickets: smallint('win_margin_wickets'),
    firstSeq: bigint('first_seq', { mode: 'number' }),
    lastSeq: bigint('last_seq', { mode: 'number' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    unique('matches_stream_cycle_uq').on(t.streamId, t.cycleNo),
    unique('matches_id_stream_uq').on(t.id, t.streamId),
    uniqueIndex('matches_one_live_per_stream')
      .on(t.streamId)
      .where(sql`${t.status} = 'live'`),
    check('matches_cycle_no', sql`${t.cycleNo} >= 1`),
    check('matches_teams_differ', sql`${t.teamAId} <> ${t.teamBId}`),
    check('matches_batting_first', sql`${t.battingFirstId} IN (${t.teamAId}, ${t.teamBId})`),
    check('matches_toss_winner', sql`${t.tossWinnerId} IN (${t.teamAId}, ${t.teamBId})`),
    check(
      'matches_winner',
      sql`${t.winnerTeamId} IS NULL OR ${t.winnerTeamId} IN (${t.teamAId}, ${t.teamBId})`,
    ),
    check('matches_status', sql`${t.status} IN ('live','completed')`),
    check(
      'matches_completed_fields',
      sql`(${t.status} = 'completed') = (${t.completedAt} IS NOT NULL AND ${t.resultText} IS NOT NULL)`,
    ),
    check(
      'matches_single_margin',
      sql`${t.winMarginRuns} IS NULL OR ${t.winMarginWickets} IS NULL`,
    ),
    check(
      'matches_seq_range',
      sql`${t.firstSeq} IS NULL OR ${t.lastSeq} IS NULL OR ${t.firstSeq} <= ${t.lastSeq}`,
    ),
  ],
);

/** Innings, including the live state needed to bowl the next ball after a restart. */
export const innings = pgTable(
  'innings',
  {
    id: pkUuid(),
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id),
    inningsNo: smallint('innings_no').notNull(),
    battingTeamId: uuid('batting_team_id')
      .notNull()
      .references(() => teams.id),
    bowlingTeamId: uuid('bowling_team_id')
      .notNull()
      .references(() => teams.id),
    status: text('status', { enum: ['live', 'completed'] })
      .notNull()
      .default('live'),
    endReason: text('end_reason', { enum: ['all_out', 'overs', 'target'] }),
    target: integer('target'),
    runs: integer('runs').notNull().default(0),
    wickets: smallint('wickets').notNull().default(0),
    legalBalls: smallint('legal_balls').notNull().default(0),
    deliveryIndex: integer('delivery_index').notNull().default(0),
    strikerId: uuid('striker_id').references(() => players.id),
    nonStrikerId: uuid('non_striker_id').references(() => players.id),
    currentBowlerId: uuid('current_bowler_id').references(() => players.id),
    previousOverBowlerId: uuid('previous_over_bowler_id').references(() => players.id),
    nextBattingOrder: smallint('next_batting_order').notNull().default(3),
    freeHitPending: boolean('free_hit_pending').notNull().default(false),
    partnershipRuns: integer('partnership_runs').notNull().default(0),
    partnershipBalls: integer('partnership_balls').notNull().default(0),
    wides: integer('wides').notNull().default(0),
    noBalls: integer('no_balls').notNull().default(0),
    byes: integer('byes').notNull().default(0),
    legByes: integer('leg_byes').notNull().default(0),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    unique('innings_match_no_uq').on(t.matchId, t.inningsNo),
    unique('innings_id_match_uq').on(t.id, t.matchId),
    check('innings_no', sql`${t.inningsNo} IN (1, 2)`),
    check('innings_teams_differ', sql`${t.battingTeamId} <> ${t.bowlingTeamId}`),
    check('innings_status', sql`${t.status} IN ('live','completed')`),
    check(
      'innings_end_reason',
      sql`(${t.status} = 'completed') = (${t.endReason} IS NOT NULL AND ${t.completedAt} IS NOT NULL)`,
    ),
    check(
      'innings_target',
      sql`(${t.inningsNo} = 1 AND ${t.target} IS NULL) OR (${t.inningsNo} = 2 AND ${t.target} IS NOT NULL AND ${t.target} >= 1)`,
    ),
    check('innings_runs', sql`${t.runs} >= 0`),
    check('innings_wickets', sql`${t.wickets} BETWEEN 0 AND 10`),
    check('innings_legal_balls', sql`${t.legalBalls} BETWEEN 0 AND 120`),
    check('innings_delivery_index', sql`${t.deliveryIndex} >= ${t.legalBalls}`),
    check('innings_next_batting_order', sql`${t.nextBattingOrder} BETWEEN 1 AND 12`),
    check(
      'innings_batters_differ',
      sql`${t.strikerId} IS NULL OR ${t.nonStrikerId} IS NULL OR ${t.strikerId} <> ${t.nonStrikerId}`,
    ),
    check(
      'innings_extras',
      sql`${t.wides} >= 0 AND ${t.noBalls} >= 0 AND ${t.byes} >= 0 AND ${t.legByes} >= 0`,
    ),
    check('innings_partnership', sql`${t.partnershipRuns} >= 0 AND ${t.partnershipBalls} >= 0`),
  ],
);

/** Append-only, authoritative delivery log (immutability enforced by trigger). */
export const balls = pgTable(
  'balls',
  {
    id: pkBigserial(),
    streamId: uuid('stream_id').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    matchId: uuid('match_id').notNull(),
    inningsId: uuid('innings_id').notNull(),
    inningsNo: smallint('innings_no').notNull(),
    overIndex: smallint('over_index').notNull(),
    ballInOver: smallint('ball_in_over').notNull(),
    deliveryInOver: smallint('delivery_in_over').notNull(),
    batterId: uuid('batter_id')
      .notNull()
      .references(() => players.id),
    nonStrikerId: uuid('non_striker_id')
      .notNull()
      .references(() => players.id),
    bowlerId: uuid('bowler_id')
      .notNull()
      .references(() => players.id),
    runsBat: smallint('runs_bat').notNull(),
    extraType: text('extra_type', {
      enum: ['none', 'wide', 'no_ball', 'bye', 'leg_bye'],
    }).notNull(),
    extraRuns: smallint('extra_runs').notNull(),
    totalRuns: smallint('total_runs').notNull(),
    isLegal: boolean('is_legal').notNull(),
    isFreeHit: boolean('is_free_hit').notNull(),
    isWicket: boolean('is_wicket').notNull(),
    wicketKind: text('wicket_kind', {
      enum: ['bowled', 'caught', 'lbw', 'run_out', 'stumped'],
    }),
    dismissedId: uuid('dismissed_id').references(() => players.id),
    fielderId: uuid('fielder_id').references(() => players.id),
    bowlerCredited: boolean('bowler_credited').notNull(),
    teamRunsAfter: integer('team_runs_after').notNull(),
    teamWicketsAfter: smallint('team_wickets_after').notNull(),
    teamLegalBallsAfter: smallint('team_legal_balls_after').notNull(),
    batterRunsAfter: integer('batter_runs_after').notNull(),
    batterBallsAfter: integer('batter_balls_after').notNull(),
    bowlerRunsAfter: integer('bowler_runs_after').notNull(),
    bowlerWicketsAfter: smallint('bowler_wickets_after').notNull(),
    bowlerLegalBallsAfter: smallint('bowler_legal_balls_after').notNull(),
    target: integer('target'),
    outcomeCode: text('outcome_code').notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().default(clockTimestamp),
  },
  (t) => [
    unique('balls_stream_seq_uq').on(t.streamId, t.seq),
    foreignKey({
      name: 'balls_innings_match_fk',
      columns: [t.inningsId, t.matchId],
      foreignColumns: [innings.id, innings.matchId],
    }),
    foreignKey({
      name: 'balls_match_stream_fk',
      columns: [t.matchId, t.streamId],
      foreignColumns: [matches.id, matches.streamId],
    }),
    index('balls_innings_over_idx').on(t.inningsId, t.overIndex),
    index('balls_match_seq_idx').on(t.matchId, t.seq),
    check('balls_seq', sql`${t.seq} > 0`),
    check('balls_innings_no', sql`${t.inningsNo} IN (1, 2)`),
    check('balls_over_index', sql`${t.overIndex} BETWEEN 0 AND 19`),
    check('balls_ball_in_over', sql`${t.ballInOver} BETWEEN 1 AND 6`),
    check('balls_delivery_in_over', sql`${t.deliveryInOver} >= ${t.ballInOver}`),
    check('balls_batters_differ', sql`${t.batterId} <> ${t.nonStrikerId}`),
    check('balls_runs_bat', sql`${t.runsBat} BETWEEN 0 AND 6`),
    check('balls_extra_runs', sql`${t.extraRuns} BETWEEN 0 AND 7`),
    check('balls_total', sql`${t.totalRuns} = ${t.runsBat} + ${t.extraRuns}`),
    check(
      'balls_extra_shape',
      sql`(${t.extraType} = 'none' AND ${t.extraRuns} = 0)
        OR (${t.extraType} = 'wide' AND ${t.runsBat} = 0 AND ${t.extraRuns} >= 1)
        OR (${t.extraType} = 'no_ball' AND ${t.extraRuns} >= 1)
        OR (${t.extraType} IN ('bye','leg_bye') AND ${t.runsBat} = 0 AND ${t.extraRuns} >= 1)`,
    ),
    check('balls_legal', sql`${t.isLegal} = (${t.extraType} NOT IN ('wide','no_ball'))`),
    check(
      'balls_wicket_shape',
      sql`${t.isWicket} = (${t.wicketKind} IS NOT NULL) AND ${t.isWicket} = (${t.dismissedId} IS NOT NULL)`,
    ),
    check(
      'balls_bowler_credit',
      sql`${t.bowlerCredited} = COALESCE(${t.wicketKind} IN ('bowled','caught','lbw','stumped'), false)`,
    ),
    check(
      'balls_free_hit_dismissal',
      sql`NOT ${t.isFreeHit} OR ${t.wicketKind} IS NULL OR ${t.wicketKind} = 'run_out'`,
    ),
    check(
      'balls_no_ball_dismissal',
      sql`${t.extraType} <> 'no_ball' OR ${t.wicketKind} IS NULL OR ${t.wicketKind} = 'run_out'`,
    ),
    check(
      'balls_wide_dismissal',
      sql`${t.extraType} <> 'wide' OR ${t.wicketKind} IS NULL OR ${t.wicketKind} IN ('run_out','stumped')`,
    ),
    check(
      'balls_snapshot',
      sql`${t.teamRunsAfter} >= 0 AND ${t.teamWicketsAfter} BETWEEN 0 AND 10
        AND ${t.teamLegalBallsAfter} BETWEEN 0 AND 120 AND ${t.batterRunsAfter} >= 0
        AND ${t.batterBallsAfter} >= 0 AND ${t.bowlerRunsAfter} >= 0
        AND ${t.bowlerWicketsAfter} BETWEEN 0 AND 10 AND ${t.bowlerLegalBallsAfter} BETWEEN 0 AND 24`,
    ),
    check(
      'balls_target',
      sql`(${t.inningsNo} = 1 AND ${t.target} IS NULL) OR (${t.inningsNo} = 2 AND ${t.target} IS NOT NULL AND ${t.target} >= 1)`,
    ),
  ],
);

/** Derived batting projection (rebuildable from `balls`). */
export const battingStats = pgTable(
  'batting_stats',
  {
    inningsId: uuid('innings_id')
      .notNull()
      .references(() => innings.id),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    battingPosition: smallint('batting_position').notNull(),
    runs: integer('runs').notNull().default(0),
    balls: integer('balls').notNull().default(0),
    fours: integer('fours').notNull().default(0),
    sixes: integer('sixes').notNull().default(0),
    dots: integer('dots').notNull().default(0),
    isOut: boolean('is_out').notNull().default(false),
    dismissalKind: text('dismissal_kind', {
      enum: ['bowled', 'caught', 'lbw', 'run_out', 'stumped'],
    }),
    dismissedByBowlerId: uuid('dismissed_by_bowler_id').references(() => players.id),
    outAtSeq: bigint('out_at_seq', { mode: 'number' }),
  },
  (t) => [
    primaryKey({ name: 'batting_stats_pk', columns: [t.inningsId, t.playerId] }),
    unique('batting_stats_position_uq').on(t.inningsId, t.battingPosition),
    check('batting_stats_position', sql`${t.battingPosition} BETWEEN 1 AND 11`),
    check(
      'batting_stats_counts',
      sql`${t.runs} >= 0 AND ${t.balls} >= 0 AND ${t.fours} >= 0 AND ${t.sixes} >= 0 AND ${t.dots} >= 0`,
    ),
    check(
      'batting_stats_out',
      sql`${t.isOut} = (${t.dismissalKind} IS NOT NULL) AND ${t.isOut} = (${t.outAtSeq} IS NOT NULL)`,
    ),
  ],
);

/** Derived bowling projection (rebuildable from `balls`). */
export const bowlingStats = pgTable(
  'bowling_stats',
  {
    inningsId: uuid('innings_id')
      .notNull()
      .references(() => innings.id),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    legalBalls: integer('legal_balls').notNull().default(0),
    runsConceded: integer('runs_conceded').notNull().default(0),
    wickets: integer('wickets').notNull().default(0),
    wides: integer('wides').notNull().default(0),
    noBalls: integer('no_balls').notNull().default(0),
    dots: integer('dots').notNull().default(0),
    maidens: integer('maidens').notNull().default(0),
    fours: integer('fours').notNull().default(0),
    sixes: integer('sixes').notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'bowling_stats_pk', columns: [t.inningsId, t.playerId] }),
    check('bowling_stats_legal_balls', sql`${t.legalBalls} BETWEEN 0 AND 24`),
    check('bowling_stats_wickets', sql`${t.wickets} BETWEEN 0 AND 10`),
    check(
      'bowling_stats_counts',
      sql`${t.runsConceded} >= 0 AND ${t.wides} >= 0 AND ${t.noBalls} >= 0 AND ${t.dots} >= 0
        AND ${t.maidens} >= 0 AND ${t.fours} >= 0 AND ${t.sixes} >= 0`,
    ),
  ],
);

/** Over windows: the prediction lifecycle (plan §10.2). */
export const overs = pgTable(
  'overs',
  {
    id: pkUuid(),
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id),
    inningsNo: smallint('innings_no').notNull(),
    overIndex: smallint('over_index').notNull(),
    inningsId: uuid('innings_id'),
    status: text('status', { enum: ['open', 'locked', 'settled', 'void'] })
      .notNull()
      .default('open'),
    runs: smallint('runs').notNull().default(0),
    legalBalls: smallint('legal_balls').notNull().default(0),
    openedAtSeq: bigint('opened_at_seq', { mode: 'number' }),
    lockedAtSeq: bigint('locked_at_seq', { mode: 'number' }),
    settledAtSeq: bigint('settled_at_seq', { mode: 'number' }),
    actualBucket: text('actual_bucket', { enum: ['0-5', '6-10', '11+'] }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('overs_match_innings_over_uq').on(t.matchId, t.inningsNo, t.overIndex),
    unique('overs_id_match_uq').on(t.id, t.matchId),
    foreignKey({
      name: 'overs_innings_match_fk',
      columns: [t.inningsId, t.matchId],
      foreignColumns: [innings.id, innings.matchId],
    }),
    uniqueIndex('overs_one_open_per_match')
      .on(t.matchId)
      .where(sql`${t.status} = 'open'`),
    check('overs_innings_no', sql`${t.inningsNo} IN (1, 2)`),
    check('overs_over_index', sql`${t.overIndex} BETWEEN 0 AND 19`),
    check('overs_status', sql`${t.status} IN ('open','locked','settled','void')`),
    check('overs_runs', sql`${t.runs} >= 0`),
    check('overs_legal_balls', sql`${t.legalBalls} BETWEEN 0 AND 6`),
    check(
      'overs_locked_seq',
      sql`(${t.status} IN ('locked','settled')) = (${t.lockedAtSeq} IS NOT NULL)`,
    ),
    check(
      'overs_settled_fields',
      sql`(${t.status} = 'settled') = (${t.settledAtSeq} IS NOT NULL AND ${t.actualBucket} IS NOT NULL)`,
    ),
    check(
      'overs_actual_bucket',
      sql`${t.actualBucket} IS NULL OR ${t.actualBucket} IN ('0-5','6-10','11+')`,
    ),
  ],
);
