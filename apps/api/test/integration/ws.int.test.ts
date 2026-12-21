import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BallDTOSchema, ServerFrameSchema, type BallDTO } from '@krikbuzz/shared';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import type { Conn } from '../../src/modules/realtime/conn.js';
import {
  commitDelivery,
  ensureCycle,
  type CommittedDelivery,
} from '../../src/modules/sim/commit.js';
import { Simulator } from '../../src/modules/sim/simulator.js';
import { openTestDb } from '../helpers/db.js';
import { createStream } from '../helpers/sim.js';
import { connect, startWsApp, strictlyPlusOne, upgradeStatus, type WsApp } from '../helpers/ws.js';

let h: DbHandle;
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
});
afterAll(async () => {
  await h.close();
});

async function streamWithBalls(n: number, publish?: (d: CommittedDelivery) => Promise<void>) {
  const s = await createStream(h.pool);
  await ensureCycle(h.pool, s.streamId);
  for (let i = 0; i < n; i++) {
    const d = await commitDelivery(h.pool, s.streamId, { source: 'admin' });
    await publish?.(d);
  }
  return s;
}

/** Commit through the same path as the simulate route: commit, then publish locally. */
const commitAndPublish = async (w: WsApp, streamId: string) => {
  const d = await commitDelivery(h.pool, streamId, { source: 'admin' });
  await w.app.hub?.publishCommitted(d);
  return d;
};

function ticker(w: WsApp, streamId: string, tickMs: number) {
  return new Simulator({
    pool: h.pool,
    connectionString: process.env.DATABASE_URL as string,
    streamId,
    tickMs,
    electionMs: 50,
    log: silent,
    onCommit: (d) => void w.app.hub?.publishCommitted(d),
  });
}

describe('WebSocket contract (§16.3 WS-C1…C5)', () => {
  let w: WsApp;
  beforeAll(async () => {
    w = await startWsApp(h, { env: { ALLOWED_ORIGINS: 'https://krikbuzz.example' } });
  });
  afterAll(async () => {
    await w.close();
  });

  it('WS-C1: plain client gets type:"ball" frames with integer seq, strictly +1, no greeting', async () => {
    const s = await createStream(h.pool);
    const sim = ticker(w, s.streamId, 25);
    const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}`);
    sim.start();
    try {
      await c.waitFor((x) => x.balls().length >= 12);
    } finally {
      await sim.stop();
      await c.close();
    }
    expect(c.frames[0]?.type).toBe('ball');
    for (const raw of c.raw.filter((r) => r.includes('"type":"ball"')))
      expect(raw).toMatch(/"seq":\d+[,}]/);
    for (const f of c.balls()) expect(Number.isInteger(f.seq)).toBe(true);
    expect(strictlyPlusOne(c.seqs())).toBe(true);
    expect(c.seqs()[0]).toBe(1);
  });

  it('WS-C2: since = last − 5 → exactly the 5 missed balls in order, then live', async () => {
    const s = await streamWithBalls(20);
    const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=15`);
    await c.waitFor((x) => x.balls().length >= 5);
    await sleep(100);
    expect(c.seqs()).toEqual([16, 17, 18, 19, 20]);
    await commitAndPublish(w, s.streamId);
    await commitAndPublish(w, s.streamId);
    await c.waitFor((x) => x.balls().length >= 7);
    expect(c.seqs()).toEqual([16, 17, 18, 19, 20, 21, 22]);
    await c.close();
  });

  it('WS-C3: unknown matchId → 404; bad since / types / missing matchId → 400; bad Origin → 403', async () => {
    const s = await streamWithBalls(0);
    expect(await upgradeStatus(`${w.wsBase}/ws?matchId=nope`)).toBe(404);
    expect(await upgradeStatus(`${w.wsBase}/ws?matchId=NOT_VALID!`)).toBe(404);
    expect(await upgradeStatus(`${w.wsBase}/ws`)).toBe(400);
    for (const since of ['-1', 'abc', '1.5', '', '9007199254740992', '99999999999999999']) {
      expect(await upgradeStatus(`${w.wsBase}/ws?matchId=${s.publicId}&since=${since}`)).toBe(400);
    }
    expect(await upgradeStatus(`${w.wsBase}/ws?matchId=${s.publicId}&types=ball,bogus`)).toBe(400);
    expect(
      await upgradeStatus(`${w.wsBase}/ws?matchId=${s.publicId}`, {
        Origin: 'https://evil.example',
      }),
    ).toBe(403);
    expect(
      await upgradeStatus(`${w.wsBase}/ws?matchId=${s.publicId}`, {
        Origin: 'https://krikbuzz.example',
      }),
    ).toBe(101);
    expect(await upgradeStatus(`${w.wsBase}/ws?matchId=${s.publicId}&since=9007199254740991`)).toBe(
      101,
    );
    expect(await upgradeStatus(`${w.wsBase}/other`)).toBe(404);
  });

  it('WS-C4: non-ball frames (hello, replay_complete, match_status, pong) have no top-level seq', async () => {
    const s = await streamWithBalls(3);
    const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=1&hello=1`);
    await c.waitFor((x) => x.frames.some((f) => f.type === 'replay_complete'));
    w.app.hub?.publishEvent(s.publicId, {
      type: 'match_status',
      id: 'ms:1:new_cycle',
      matchId: s.publicId,
      cycle: 1,
      status: 'new_cycle',
    });
    c.ws.send(JSON.stringify({ type: 'ping' }));
    await c.waitFor(
      (x) =>
        x.frames.some((f) => f.type === 'pong') && x.frames.some((f) => f.type === 'match_status'),
    );
    expect(c.frames.map((f) => f.type)).toEqual([
      'hello',
      'ball',
      'ball',
      'replay_complete',
      'match_status',
      'pong',
    ]);
    for (const f of c.frames) {
      ServerFrameSchema.parse(f);
      if (f.type !== 'ball') expect(f).not.toHaveProperty('seq');
    }
    expect(c.frames[0]).toMatchObject({
      type: 'hello',
      matchId: s.publicId,
      lastSeq: 3,
      instance: 'api-1',
    });
    expect(c.frames[3]).toEqual({ type: 'replay_complete', lastSeq: 3 });
    await c.close();
  });

  it('WS-C5: immutable BallDTO fields from REST and WebSocket are deep-equal for the same seq', async () => {
    const s = await streamWithBalls(0);
    const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=0`);
    for (let i = 0; i < 15; i++) await commitAndPublish(w, s.streamId); // live frames
    await c.waitFor((x) => x.balls().length >= 15);
    const late = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=0`); // replayed (ring) frames
    await late.waitFor((x) => x.balls().length >= 15);
    const rest = (await (
      await fetch(`${w.base}/api/matches/${s.publicId}/balls?since=0`)
    ).json()) as { balls: BallDTO[] };
    const strip = (b: Record<string, unknown>) => {
      const copy = { ...b };
      for (const k of ['commentary', 'committedAt', 'broadcastAt', 'type'])
        Reflect.deleteProperty(copy, k);
      return copy;
    };
    for (const client of [c, late]) {
      expect(client.balls().map((f) => strip(f))).toEqual(
        rest.balls.map((b) => strip(BallDTOSchema.parse(b))),
      );
    }
    for (const f of c.balls())
      expect(Date.parse(f.broadcastAt as string)).toBeGreaterThanOrEqual(
        Date.parse(f.committedAt as string),
      );
    await c.close();
    await late.close();
  });

  it('types filter: types=match_status receives no balls but stays in sequence', async () => {
    const s = await streamWithBalls(2);
    const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=0&types=match_status`);
    await commitAndPublish(w, s.streamId);
    w.app.hub?.publishEvent(s.publicId, {
      type: 'match_status',
      id: 'ms:1:x',
      matchId: s.publicId,
      cycle: 1,
      status: 'new_cycle',
    });
    await c.waitFor((x) => x.frames.length >= 1);
    await sleep(50);
    expect(c.frames.map((f) => f.type)).toEqual(['match_status']);
    await c.close();
  });
});

describe('Replay and recovery (IT-14…IT-18)', () => {
  it('IT-14: LISTEN connection killed → reconciler delivers within 300 ms; LISTEN reconnects', async () => {
    const w = await startWsApp(h);
    try {
      const s = await streamWithBalls(1);
      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=1`);
      const pid = w.app.hub?.listenPid;
      await h.pool.query('SELECT pg_terminate_backend($1)', [pid]);
      const latencies: number[] = [];
      for (let i = 0; i < 5; i++) {
        // Commit without the in-process publish: only NOTIFY (dead) or the reconciler can deliver.
        const d = await commitDelivery(h.pool, s.streamId, { source: 'admin' });
        await c.waitFor((x) => x.received.has(d.seq), 2000);
        latencies.push((c.received.get(d.seq) as number) - d.committedAt.getTime());
        await sleep(40);
      }
      expect(Math.max(...latencies)).toBeLessThan(300);
      expect(c.seqs()).toEqual([2, 3, 4, 5, 6]);
      const until = Date.now() + 5000;
      while ((w.app.hub?.listenPid ?? pid) === pid && Date.now() < until) await sleep(20);
      expect(w.app.hub?.listenPid).not.toBe(pid);
      expect(w.app.hub?.listenPid).toBeTypeOf('number');
      await c.close();
    } finally {
      await w.close();
    }
  });

  it('IT-15: balls committed during instance boot (after LISTEN, after last_seq read) are delivered exactly once', async () => {
    const s = await streamWithBalls(3);
    const w = await startWsApp(h, {
      realtime: {
        hooks: {
          afterListen: async () => {
            await commitDelivery(h.pool, s.streamId, { source: 'admin' }); // seq 4: before the read
          },
          afterRead: async () => {
            await commitDelivery(h.pool, s.streamId, { source: 'admin' }); // seq 5: after the read
          },
        },
      },
    });
    try {
      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=3`);
      await c.waitFor((x) => x.balls().length >= 2);
      await commitAndPublish(w, s.streamId);
      await c.waitFor((x) => x.balls().length >= 3);
      await sleep(400); // NOTIFY grace + reconciler: nothing may arrive twice
      expect(c.seqs()).toEqual([4, 5, 6]);
      await c.close();
    } finally {
      await w.close();
    }
  });

  it('IT-17: balls committed between registration and the replay query are delivered exactly once', async () => {
    const s = await streamWithBalls(10);
    let fired = false;
    const w: WsApp = await startWsApp(h, {
      realtime: {
        hooks: {
          afterRegister: async () => {
            if (fired) return;
            fired = true;
            await commitAndPublish(w, s.streamId); // seq 11 → conn.ballBuffer (live ingest)
            await commitDelivery(h.pool, s.streamId, { source: 'admin' }); // seq 12: not published
            await commitAndPublish(w, s.streamId); // seq 13 → room gap → repair, buffered
          },
        },
      },
    });
    try {
      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=6&hello=1`);
      await c.waitFor((x) => x.frames.some((f) => f.type === 'replay_complete'));
      await commitAndPublish(w, s.streamId);
      await c.waitFor((x) => x.balls().length >= 8);
      await sleep(100);
      expect(c.seqs()).toEqual([7, 8, 9, 10, 11, 12, 13, 14]);
      await c.close();
    } finally {
      await w.close();
    }
  });

  it('IT-18: since ahead of a lagging hub but ≤ PostgreSQL → no SINCE_AHEAD, no duplicate; beyond PostgreSQL → SINCE_AHEAD', async () => {
    const hooks: { pausePublication?: boolean } = {};
    const w = await startWsApp(h, { realtime: { hooks } });
    try {
      const s = await streamWithBalls(0);
      const warm = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=0`); // creates the room
      for (let i = 0; i < 4; i++) await commitAndPublish(w, s.streamId);
      await warm.waitFor((x) => x.balls().length >= 4);
      hooks.pausePublication = true; // hub stops ingesting: it lags PostgreSQL
      for (let i = 0; i < 6; i++) await commitAndPublish(w, s.streamId); // db last_seq = 10
      await sleep(400);
      expect(w.app.hub?.room(s.publicId)?.lastBroadcastSeq).toBe(4);

      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=7&hello=1`);
      await c.waitFor((x) => x.frames.some((f) => f.type === 'replay_complete'));
      await c.waitFor((x) => x.balls().length >= 3); // 8, 9, 10 repaired from PostgreSQL
      expect(c.frames.some((f) => f.type === 'notice')).toBe(false);
      hooks.pausePublication = false;
      await commitAndPublish(w, s.streamId);
      await c.waitFor((x) => x.balls().length >= 4);
      await sleep(300);
      expect(c.seqs()).toEqual([8, 9, 10, 11]);
      expect(warm.seqs()).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));

      const ahead = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=500&hello=1`);
      await ahead.waitFor((x) => x.frames.some((f) => f.type === 'replay_complete'));
      expect(ahead.frames.find((f) => f.type === 'notice')).toEqual({
        type: 'notice',
        code: 'SINCE_AHEAD',
        lastSeq: 11,
      });
      await commitAndPublish(w, s.streamId);
      await ahead.waitFor((x) => x.balls().length >= 1);
      expect(ahead.seqs()).toEqual([12]);
      for (const x of [c, warm, ahead]) await x.close();
    } finally {
      await w.close();
    }
  });

  it('IT-16: replay of > 5,000 missed balls (database pages + ring) is complete, ordered and memory-bounded while live balls arrive', async () => {
    let conn: Conn | undefined;
    const w = await startWsApp(h, {
      realtime: {
        hooks: {
          afterRegister: (c) => {
            conn ??= c.hello ? c : undefined;
          },
        },
      },
    });
    try {
      const s = await streamWithBalls(0);
      const warm = await connect(`${w.wsBase}/ws?matchId=${s.publicId}`); // creates the room
      const N = 5200;
      for (let i = 0; i < N; i++) await commitAndPublish(w, s.streamId); // ring holds the last 2,000
      await warm.close();
      expect(w.app.hub?.room(s.publicId)?.ring.firstSeq).toBe(N - 1999);

      const sim = ticker(w, s.streamId, 20); // live balls during the replay
      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=0&hello=1`);
      sim.start();
      try {
        await c.waitFor((x) => x.frames.some((f) => f.type === 'replay_complete'), 120_000);
        await c.waitFor((x) => x.seqs().length >= N + 10, 20_000);
      } finally {
        await sim.stop();
      }
      const seqs = c.seqs();
      expect(seqs.slice(0, N)).toEqual(Array.from({ length: N }, (_, i) => i + 1));
      expect(strictlyPlusOne(seqs)).toBe(true);
      expect(new Set(seqs).size).toBe(seqs.length);
      expect(conn?.maxBallBuffer ?? 0).toBeLessThan(3000);
      await c.close();
    } finally {
      await w.close();
    }
  }, 600_000);
});

describe('Bounded buffers, heartbeat, per-IP cap, metrics', () => {
  it('a replaying client whose event buffer exceeds 500 frames is closed with 4008 slow_consumer', async () => {
    const s = await streamWithBalls(2);
    const w: WsApp = await startWsApp(h, {
      realtime: {
        hooks: {
          afterRegister: () => {
            for (let i = 0; i < 501; i++) {
              w.app.hub?.publishEvent(s.publicId, {
                type: 'match_status',
                id: `ms:1:${String(i)}`,
                matchId: s.publicId,
                cycle: 1,
                status: 'new_cycle',
              });
            }
          },
        },
      },
      env: { METRICS_TOKEN: 'metrics-token-0123456789' },
    });
    try {
      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=0`);
      expect(await c.closeCode).toBe(4008);
      const m = await fetch(`${w.base}/api/metrics`, {
        headers: { authorization: 'Bearer metrics-token-0123456789' },
      });
      expect(m.status).toBe(200);
      expect(await m.text()).toMatch(/krikbuzz_ws_slow_consumer_closes_total 1/);
    } finally {
      await w.close();
    }
  });

  it('heartbeat terminates a client that stops answering pings', async () => {
    const w = await startWsApp(h, { realtime: { heartbeatMs: 60 } });
    try {
      const s = await streamWithBalls(0);
      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}`);
      await sleep(200);
      expect(w.app.hub?.connectionCount).toBe(1); // a healthy client answers pings
      (c.ws as unknown as { _socket: { pause(): void } })._socket.pause(); // stops reading pings
      const until = Date.now() + 3000;
      while ((w.app.hub?.connectionCount ?? 0) > 0 && Date.now() < until) await sleep(20);
      expect(w.app.hub?.connectionCount).toBe(0);
      c.ws.terminate();
    } finally {
      await w.close();
    }
  });

  it('per-IP connection cap → 429; slots are released on close', async () => {
    const w = await startWsApp(h, { env: { WS_MAX_CONN_PER_IP: '2' } });
    try {
      const s = await streamWithBalls(0);
      const a = await connect(`${w.wsBase}/ws?matchId=${s.publicId}`);
      const b = await connect(`${w.wsBase}/ws?matchId=${s.publicId}`);
      expect(await upgradeStatus(`${w.wsBase}/ws?matchId=${s.publicId}`)).toBe(429);
      expect(await upgradeStatus(`${w.wsBase}/ws?matchId=nope`)).toBe(429);
      await a.close();
      await sleep(50);
      expect(await upgradeStatus(`${w.wsBase}/ws?matchId=${s.publicId}`)).toBe(101);
      await b.close();
    } finally {
      await w.close();
    }
  });

  it('metrics: 404 without METRICS_TOKEN, 401 with a wrong token; commit→broadcast histogram and ball_publications recorded', async () => {
    const plain = await startWsApp(h);
    expect((await fetch(`${plain.base}/api/metrics`)).status).toBe(404);
    await plain.close();
    const w = await startWsApp(h, { env: { METRICS_TOKEN: 'metrics-token-0123456789' } });
    try {
      const s = await streamWithBalls(0);
      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}`);
      for (let i = 0; i < 3; i++) await commitAndPublish(w, s.streamId);
      await c.waitFor((x) => x.balls().length >= 3);
      expect(
        (
          await fetch(`${w.base}/api/metrics`, {
            headers: { authorization: 'Bearer wrong-token-000000000' },
          })
        ).status,
      ).toBe(401);
      const text = await (
        await fetch(`${w.base}/api/metrics`, {
          headers: { authorization: 'Bearer metrics-token-0123456789' },
        })
      ).text();
      expect(text).toMatch(/krikbuzz_ws_connections 1/);
      expect(text).toMatch(/krikbuzz_commit_to_broadcast_ms_count 3/);
      await sleep(100);
      const pubs = await h.pool.query<{ seq: number; instance_id: string }>(
        'SELECT seq, instance_id FROM ball_publications WHERE stream_id = $1 ORDER BY seq',
        [s.streamId],
      );
      expect(pubs.rows).toEqual([1, 2, 3].map((seq) => ({ seq, instance_id: 'api-1' })));
      await c.close();
    } finally {
      await w.close();
    }
  });
});
