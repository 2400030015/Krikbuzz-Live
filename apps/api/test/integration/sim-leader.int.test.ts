import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import {
  BALL_COLUMNS,
  FencingError,
  clearLiveStateCache,
  commitDelivery,
  ensureCycle,
  factsFromRow,
  type BallRow,
} from '../../src/modules/sim/commit.js';
import { Simulator, leaderPresent } from '../../src/modules/sim/simulator.js';
import { simulateDelivery } from '@krikbuzz/shared';
import { infoOf, loadTeams } from '../../src/modules/sim/teams.js';
import { openTestDb } from '../helpers/db.js';
import { createStream, isContiguous, rebuildFromDb, streamSeqs } from '../helpers/sim.js';

let h: DbHandle;
const url = process.env.DATABASE_URL as string;
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => Promise<boolean> | boolean, timeoutMs = 15_000) => {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not met in time');
    await sleep(25);
  }
};
const sim = (streamId: string, extra: Partial<ConstructorParameters<typeof Simulator>[0]> = {}) =>
  new Simulator({
    pool: h.pool,
    connectionString: url,
    streamId,
    tickMs: 40,
    electionMs: 100,
    livenessMs: 200,
    log: silent,
    ...extra,
  });

beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
});
afterAll(async () => {
  await h.close();
});

describe('leader election and fencing', () => {
  it('IT-04: two instances, one writer; killing the leader session hands over with no duplicate or missing seq', async () => {
    const { streamId } = await createStream(h.pool);
    const a = sim(streamId);
    const b = sim(streamId);
    a.start();
    b.start();
    try {
      await until(() => a.status.commits + b.status.commits >= 10);
      expect([a.status.leader, b.status.leader].filter(Boolean)).toHaveLength(1);
      expect(await leaderPresent(h.pool, streamId)).toBe(true);
      const leader = a.status.leader ? a : b;
      const standby = leader === a ? b : a;
      expect(standby.status.commits).toBe(0);
      const firstEpoch = leader.status.epoch;

      // Kill the leader's lock session from outside (crash / partition of its DB session).
      await h.pool.query('SELECT pg_terminate_backend($1)', [leader.status.lockPid]);
      await until(() => standby.status.leader && standby.status.commits >= 10);
      expect(standby.status.epoch).toBeGreaterThan(firstEpoch ?? 0);
      // The old leader stepped down and does not write again.
      await until(() => !leader.status.leader);
      const before = leader.status.commits;
      await sleep(300);
      expect(leader.status.commits).toBe(before);
    } finally {
      await a.stop();
      await b.stop();
    }
    const seqs = await streamSeqs(h.pool, streamId);
    expect(seqs.length).toBeGreaterThanOrEqual(20);
    expect(isContiguous(seqs)).toBe(true);
    expect(await leaderPresent(h.pool, streamId)).toBe(false);
  }, 60_000);

  it('IT-05: a tick with a stale fencing epoch is rejected and writes nothing', async () => {
    const { streamId } = await createStream(h.pool);
    await ensureCycle(h.pool, streamId);
    const e = await h.pool.query<{ simulator_epoch: number }>(
      'UPDATE match_streams SET simulator_epoch = simulator_epoch + 2 WHERE id = $1 RETURNING simulator_epoch',
      [streamId],
    );
    const current = e.rows[0]?.simulator_epoch as number;
    await commitDelivery(h.pool, streamId, { source: 'ticker', epoch: current });
    await expect(
      commitDelivery(h.pool, streamId, { source: 'ticker', epoch: current - 1 }),
    ).rejects.toBeInstanceOf(FencingError);
    await expect(commitDelivery(h.pool, streamId, { source: 'ticker' })).rejects.toThrow(/epoch/);
    expect(await streamSeqs(h.pool, streamId)).toEqual([1]);
  });

  it('a simulator whose epoch is bumped by another process is fenced, steps down and re-elects', async () => {
    const { streamId } = await createStream(h.pool);
    const steppedDown: string[] = [];
    const a = sim(streamId, {
      log: { ...silent, warn: (o: unknown) => void steppedDown.push(JSON.stringify(o)) },
    });
    a.start();
    try {
      await until(() => a.status.commits >= 3);
      const bumped = await h.pool.query<{ simulator_epoch: number }>(
        'UPDATE match_streams SET simulator_epoch = simulator_epoch + 1 WHERE id = $1 RETURNING simulator_epoch',
        [streamId],
      );
      const fenceEpoch = bumped.rows[0]?.simulator_epoch as number;
      // Next tick is fenced → step down (releases the lock) → re-election with a newer epoch.
      await until(() => steppedDown.some((l) => l.includes('fenced')));
      await until(() => (a.status.epoch ?? 0) > fenceEpoch);
      const commitsAfter = a.status.commits;
      await until(() => a.status.commits >= commitsAfter + 3);
    } finally {
      await a.stop();
    }
    expect(isContiguous(await streamSeqs(h.pool, streamId))).toBe(true);
  }, 30_000);

  it('watchdog: a tick blocked for more than 3 s is logged as stalled, then as recovered; seqs stay contiguous', async () => {
    const { streamId } = await createStream(h.pool);
    const errors: string[] = [];
    const warns: string[] = [];
    const a = sim(streamId, {
      log: {
        ...silent,
        error: (_o: unknown, m?: string) => void errors.push(m ?? ''),
        warn: (o: unknown, m?: string) => void warns.push(`${m ?? ''} ${JSON.stringify(o)}`),
      },
    });
    a.start();
    const blocker = await h.pool.connect();
    try {
      await until(() => a.status.commits >= 3);
      // Hold the stream row lock: the next tick waits on it, as on a stalled database.
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM match_streams WHERE id = $1 FOR UPDATE', [streamId]);
      await sleep(4500);
      expect(errors).toContain('simulator tick stalled');
      await blocker.query('COMMIT');
      await until(() => warns.some((w) => w.startsWith('simulator tick recovered')));
      const before = a.status.commits;
      await until(() => a.status.commits >= before + 3);
    } finally {
      blocker.release();
      await a.stop();
    }
    expect(errors.filter((e) => e === 'simulator tick stalled')).toHaveLength(1);
    expect(isContiguous(await streamSeqs(h.pool, streamId))).toBe(true);
  }, 30_000);

  it('IT-07: restart mid-innings continues at last_seq + 1 with the same striker, bowler and RNG outcome', async () => {
    const { streamId } = await createStream(h.pool);
    await ensureCycle(h.pool, streamId);
    for (let i = 0; i < 40; i++) await commitDelivery(h.pool, streamId, { source: 'admin' });

    // What the engine says the next delivery must be, computed independently from stored balls.
    const live = await h.pool.query<{
      id: string;
      seed: number;
      batting_team_id: string;
      bowling_team_id: string;
    }>(
      `SELECT i.id, m.seed, i.batting_team_id, i.bowling_team_id
         FROM match_streams s JOIN matches m ON m.id = s.current_match_id
         JOIN innings i ON i.match_id = m.id AND i.status = 'live' WHERE s.id = $1`,
      [streamId],
    );
    const row = live.rows[0];
    if (row === undefined) throw new Error('no live innings');
    const state = await rebuildFromDb(h.pool, row.id);
    const client = await h.pool.connect();
    const teams = await loadTeams(client, [row.batting_team_id, row.bowling_team_id]).finally(
      () => {
        client.release();
      },
    );
    const expected = simulateDelivery(state, {
      seed: row.seed,
      battingTeam: infoOf(teams, row.batting_team_id).team,
      bowlingTeam: infoOf(teams, row.bowling_team_id).team,
    }).ball;

    // "Restart": drop in-process state, then a fresh simulator takes over.
    clearLiveStateCache();
    const s = sim(streamId);
    s.start();
    try {
      await until(() => s.status.commits >= 1);
    } finally {
      await s.stop();
    }
    const b41 = await h.pool.query<BallRow>(
      `SELECT ${BALL_COLUMNS} FROM balls WHERE stream_id = $1 AND seq = 41`,
      [streamId],
    );
    const stored = b41.rows[0];
    if (stored === undefined) throw new Error('seq 41 missing');
    expect(factsFromRow(stored, expected.deliveryIndex)).toEqual(expected);
    expect(isContiguous(await streamSeqs(h.pool, streamId))).toBe(true);
  }, 30_000);
});
