import { z } from 'zod';
import { BallDTOSchema } from './match.js';

/**
 * WebSocket server → client frames (plan §9.6). Only `ball` frames carry a top-level `seq`;
 * every other frame has a unique `id` (with cycle and innings, so ids never collide across
 * cycles) and is ordered only by arrival.
 */

export const EVENT_TYPES = [
  'ball',
  'commentary',
  'chat',
  'prediction_window',
  'leaderboard',
  'innings_summary',
  'match_status',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const iso = z.string().min(1);

export const BallFrameSchema = BallDTOSchema.extend({
  type: z.literal('ball'),
  committedAt: iso,
  broadcastAt: iso,
});
export type BallFrame = z.infer<typeof BallFrameSchema>;

export const CommentaryFrameSchema = z.object({
  type: z.literal('commentary'),
  id: z.string(),
  matchId: z.string(),
  ballSeq: z.number().int().positive(),
  text: z.string(),
  source: z.enum(['ai', 'fallback']),
});

export const ChatFrameSchema = z.object({
  type: z.literal('chat'),
  id: z.string(),
  chatSeq: z.number().int().positive(),
  matchId: z.string(),
  user: z.object({ id: z.string(), name: z.string() }),
  text: z.string(),
  createdAt: iso,
});

export const PredictionWindowFrameSchema = z.object({
  type: z.literal('prediction_window'),
  id: z.string(),
  matchId: z.string(),
  cycle: z.number().int().positive(),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0).max(19),
  status: z.enum(['open', 'locked', 'settled', 'void']),
  runs: z.number().int().nullable(),
  bucket: z.enum(['0-5', '6-10', '11+']).nullable(),
  atBallSeq: z.number().int().nonnegative(),
  windowVersion: z.number().int().nonnegative(),
  eligible: z
    .object({
      cycle: z.number().int().positive(),
      innings: z.union([z.literal(1), z.literal(2)]),
      over: z.number().int().min(0).max(19),
      windowId: z.string(),
    })
    .nullable(),
});

export const LeaderboardFrameSchema = z.object({
  type: z.literal('leaderboard'),
  id: z.string(),
  matchId: z.string(),
  cycle: z.number().int().positive(),
  leaderboardVersion: z.number().int().nonnegative(),
  settled: z.object({ innings: z.number().int(), over: z.number().int() }),
  top: z.array(
    z.object({
      rank: z.number().int().positive(),
      userId: z.string(),
      name: z.string(),
      points: z.number().int(),
    }),
  ),
});

export const InningsSummaryFrameSchema = z.object({
  type: z.literal('innings_summary'),
  id: z.string(),
  matchId: z.string(),
  cycle: z.number().int().positive(),
  innings: z.union([z.literal(1), z.literal(2)]),
  highlights: z.array(z.object({ text: z.string(), evidenceSeqs: z.array(z.number().int()) })),
  source: z.enum(['ai', 'fallback']),
});

export const MatchStatusFrameSchema = z.object({
  type: z.literal('match_status'),
  id: z.string(),
  matchId: z.string(),
  cycle: z.number().int().positive(),
  status: z.enum(['innings_complete', 'completed', 'new_cycle']),
  innings: z.union([z.literal(1), z.literal(2)]).optional(),
  result: z.string().nullable().optional(),
});

/** Control frames, sent only when the client connects with `hello=1`. */
export const HelloFrameSchema = z.object({
  type: z.literal('hello'),
  matchId: z.string(),
  lastSeq: z.number().int().nonnegative(),
  streamInstanceId: z.string(),
  serverTime: z.number().int(),
  instance: z.string(),
});
export const ReplayCompleteFrameSchema = z.object({
  type: z.literal('replay_complete'),
  lastSeq: z.number().int().nonnegative(),
});
export const NoticeFrameSchema = z.object({
  type: z.literal('notice'),
  code: z.literal('SINCE_AHEAD'),
  lastSeq: z.number().int().nonnegative(),
});
export const PongFrameSchema = z.object({ type: z.literal('pong') });

export const NonBallEventSchema = z.discriminatedUnion('type', [
  CommentaryFrameSchema,
  ChatFrameSchema,
  PredictionWindowFrameSchema,
  LeaderboardFrameSchema,
  InningsSummaryFrameSchema,
  MatchStatusFrameSchema,
]);
export type NonBallEvent = z.infer<typeof NonBallEventSchema>;

export const ServerFrameSchema = z.discriminatedUnion('type', [
  BallFrameSchema,
  CommentaryFrameSchema,
  ChatFrameSchema,
  PredictionWindowFrameSchema,
  LeaderboardFrameSchema,
  InningsSummaryFrameSchema,
  MatchStatusFrameSchema,
  HelloFrameSchema,
  ReplayCompleteFrameSchema,
  NoticeFrameSchema,
  PongFrameSchema,
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;

/** WebSocket close codes used by the hub (plan §9.3, §9.7). */
export const WS_CLOSE = {
  goingAway: 1001,
  internal: 1011,
  /** Server restarting (plan §18.4): reconnect with the last seq. */
  serviceRestart: 1012,
  slowConsumer: 4008,
} as const;
