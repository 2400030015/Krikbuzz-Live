import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, NonBallEventSchema, ServerFrameSchema } from '../src/index.js';

describe('WebSocket event schemas (§9.6)', () => {
  it('accepts the documented non-ball frames, none with a top-level seq', () => {
    const frames = [
      {
        type: 'commentary',
        id: 'c:42:4182',
        matchId: 'demo',
        ballSeq: 4182,
        text: 'Six!',
        source: 'ai',
      },
      {
        type: 'chat',
        id: 'm:99121',
        chatSeq: 5120,
        matchId: 'demo',
        user: { id: 'u', name: 'Riya' },
        text: 'What a hit!',
        createdAt: '2026-12-21T10:13:22.497Z',
      },
      {
        type: 'prediction_window',
        id: 'pw:42:2:14:locked',
        matchId: 'demo',
        cycle: 42,
        innings: 2,
        over: 14,
        status: 'locked',
        runs: 9,
        bucket: '6-10',
        atBallSeq: 4189,
        windowVersion: 4189,
        eligible: { cycle: 42, innings: 2, over: 15, windowId: 'w' },
      },
      {
        type: 'leaderboard',
        id: 'lb:42:2:14',
        matchId: 'demo',
        cycle: 42,
        leaderboardVersion: 4189,
        settled: { innings: 2, over: 14 },
        top: [{ rank: 1, userId: 'u', name: 'Riya', points: 43 }],
      },
      {
        type: 'innings_summary',
        id: 'is:42:1',
        matchId: 'demo',
        cycle: 42,
        innings: 1,
        highlights: [{ text: 'x', evidenceSeqs: [3990] }],
        source: 'ai',
      },
      {
        type: 'match_status',
        id: 'ms:42:completed',
        matchId: 'demo',
        cycle: 42,
        status: 'completed',
        result: 'X won',
      },
    ];
    for (const f of frames) {
      expect(NonBallEventSchema.parse(f)).toEqual(f);
      expect(ServerFrameSchema.parse(f)).not.toHaveProperty('seq');
    }
  });

  it('accepts control frames and rejects unknown types', () => {
    expect(ServerFrameSchema.parse({ type: 'replay_complete', lastSeq: 7 })).toEqual({
      type: 'replay_complete',
      lastSeq: 7,
    });
    expect(ServerFrameSchema.parse({ type: 'notice', code: 'SINCE_AHEAD', lastSeq: 3 }).type).toBe(
      'notice',
    );
    expect(() => ServerFrameSchema.parse({ type: 'other' })).toThrow();
    expect(EVENT_TYPES).toContain('ball');
  });
});
