import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  AuthResponseSchema,
  BallDTOSchema,
  ErrorEnvelopeSchema,
  MatchSnapshotSchema,
  MatchesResponseSchema,
  ScorecardSchema,
  SimulateResponseSchema,
  type BallDTO,
} from '@krikbuzz/shared';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import { createAdmin } from '../../src/modules/auth/admin.js';
import { commitDelivery, ensureCycle } from '../../src/modules/sim/commit.js';
import { Simulator } from '../../src/modules/sim/simulator.js';
import { openTestDb } from '../helpers/db.js';
import { GOOD_PASSWORD, buildTestApp, randomIp, uniqueEmail } from '../helpers/app.js';
import { createStream, isContiguous, streamSeqs } from '../helpers/sim.js';

let h: DbHandle;
let app: FastifyInstance;
let adminToken: string;
let fanToken: string;
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
  app = await buildTestApp(h);
  const email = uniqueEmail('admin');
  await createAdmin(h.pool, { email, password: GOOD_PASSWORD, name: 'Ops' });
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: randomIp(),
    payload: { email, password: GOOD_PASSWORD },
  });
  adminToken = AuthResponseSchema.parse(login.json()).token;
  const fan = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    remoteAddress: randomIp(),
    payload: { email: uniqueEmail(), password: GOOD_PASSWORD, name: 'Fan' },
  });
  fanToken = AuthResponseSchema.parse(fan.json()).token;
});
afterAll(async () => {
  await app.close();
  await h.close();
});

const get = (url: string) => app.inject({ method: 'GET', url });
const simulate = (publicId: string, body?: unknown, token: string | null = adminToken) =>
  app.inject({
    method: 'POST',
    url: `/api/matches/${publicId}/simulate`,
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });

async function streamWithBalls(n: number) {
  const s = await createStream(h.pool);
  await ensureCycle(h.pool, s.streamId);
  for (let i = 0; i < n; i++) await commitDelivery(h.pool, s.streamId, { source: 'admin' });
  return s;
}

describe('GET /api/matches (§8.5)', () => {
  it('lists demo as live with the documented shape', async () => {
    const demo = await h.pool.query<{ id: string }>(
      "SELECT id FROM match_streams WHERE public_id = 'demo'",
    );
    await ensureCycle(h.pool, demo.rows[0]?.id as string);
    const res = await get('/api/matches');
    expect(res.statusCode).toBe(200);
    const body = MatchesResponseSchema.parse(res.json());
    const d = body.matches.find((m) => m.id === 'demo');
    expect(d).toMatchObject({ status: 'live', format: 'T20', innings: 1 });
    expect(d?.score).toMatchObject({ target: null, required: null, rrr: null });
  });
});

describe('GET /api/matches/:id/balls (§8.6)', () => {
  let s: { streamId: string; publicId: string };
  beforeAll(async () => {
    s = await streamWithBalls(1050); // crosses the 1,000-row streaming page
  }, 120_000);

  it('since=0 returns every ball, ascending, exact {balls} envelope, count = lastSeq − since', async () => {
    const res = await get(`/api/matches/${s.publicId}/balls?since=0`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    const body = res.json<{ balls: unknown[] }>();
    expect(Object.keys(body)).toEqual(['balls']);
    const balls = body.balls.map((b) => BallDTOSchema.parse(b));
    expect(balls).toHaveLength(1050);
    expect(balls.map((b) => b.seq)).toEqual(Array.from({ length: 1050 }, (_, i) => i + 1));
  }, 30_000);

  it('since=n returns exactly lastSeq − n balls, all with seq > n; no since = since 0', async () => {
    const res = await get(`/api/matches/${s.publicId}/balls?since=1000`);
    const seqs = res.json<{ balls: BallDTO[] }>().balls.map((b) => b.seq);
    expect(seqs).toEqual(Array.from({ length: 50 }, (_, i) => 1001 + i));
    expect(
      (await get(`/api/matches/${s.publicId}/balls`)).json<{ balls: BallDTO[] }>().balls,
    ).toHaveLength(1050);
  });

  it('since=latest (or beyond) returns []', async () => {
    expect((await get(`/api/matches/${s.publicId}/balls?since=1050`)).json()).toEqual({
      balls: [],
    });
    expect((await get(`/api/matches/${s.publicId}/balls?since=999999`)).json()).toEqual({
      balls: [],
    });
  });

  it.each(['-1', 'abc', '1.5', ''])('since=%j → 400', async (since) => {
    const res = await get(`/api/matches/${s.publicId}/balls?since=${since}`);
    expect(res.statusCode).toBe(400);
    expect(ErrorEnvelopeSchema.parse(res.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('optional limit pages with hasMore / nextSince', async () => {
    const a = (await get(`/api/matches/${s.publicId}/balls?since=10&limit=5`)).json<{
      balls: BallDTO[];
      hasMore: boolean;
      nextSince: number;
    }>();
    expect(a.balls.map((b) => b.seq)).toEqual([11, 12, 13, 14, 15]);
    expect(a).toMatchObject({ hasMore: true, nextSince: 15 });
    const z = (await get(`/api/matches/${s.publicId}/balls?since=1048&limit=5`)).json<{
      hasMore: boolean;
      nextSince: number;
    }>();
    expect(z).toMatchObject({ hasMore: false, nextSince: 1050 });
    expect((await get(`/api/matches/${s.publicId}/balls?limit=0`)).statusCode).toBe(400);
    expect((await get(`/api/matches/${s.publicId}/balls?limit=5001`)).statusCode).toBe(400);
  });

  it('ball DTO fields are consistent with the stored facts and the scoreboard rules', async () => {
    const balls = (await get(`/api/matches/${s.publicId}/balls?since=0&limit=200`)).json<{
      balls: BallDTO[];
    }>().balls;
    let prev: BallDTO | undefined;
    for (const b of balls) {
      expect(b.matchId).toBe(s.publicId);
      expect(b.runs.total).toBe(b.runs.bat + b.runs.extras);
      expect(b.legal).toBe(
        b.extra === null || b.extra.type === 'bye' || b.extra.type === 'leg_bye',
      );
      expect(b.score.overs).toBe(
        `${String(Math.floor(b.score.legalBalls / 6))}.${String(b.score.legalBalls % 6)}`,
      );
      expect(b.description).toContain(b.bowler.name);
      if (prev !== undefined && prev.innings === b.innings) {
        expect(b.score.runs).toBe(prev.score.runs + b.runs.total);
        expect(b.score.legalBalls).toBe(prev.score.legalBalls + (b.legal ? 1 : 0));
      }
      prev = b;
    }
  });

  it('unknown match → 404 MATCH_NOT_FOUND; cycle filter narrows to one cycle', async () => {
    const res = await get('/api/matches/nope/balls');
    expect(res.statusCode).toBe(404);
    expect(ErrorEnvelopeSchema.parse(res.json()).error.code).toBe('MATCH_NOT_FOUND');
    const c1 = (await get(`/api/matches/${s.publicId}/balls?cycle=1&limit=5000`)).json<{
      balls: BallDTO[];
    }>().balls;
    expect(c1.length).toBeGreaterThan(0);
    expect(c1.every((b) => b.cycle === 1)).toBe(true);
  });
});

describe('GET /api/matches/:id and /scorecard', () => {
  it('snapshot and scorecard agree with the innings and the latest ball', async () => {
    const s = await streamWithBalls(30);
    const snap = (await get(`/api/matches/${s.publicId}`)).json<
      Record<string, unknown> & { asOfSeq: number; score: { runs: number } }
    >();
    MatchSnapshotSchema.parse(snap);
    expect(snap).toMatchObject({ id: s.publicId, asOfSeq: 30, lastSeq: 30, innings: 1 });
    expect(typeof snap.streamInstanceId).toBe('string');
    const last = (await get(`/api/matches/${s.publicId}/balls?since=29`)).json<{
      balls: BallDTO[];
    }>().balls[0];
    expect(snap.score).toEqual(last?.score);
    const card = (await get(`/api/matches/${s.publicId}/scorecard`)).json<{
      innings: {
        score: { runs: number };
        extras: { total: number };
        batting: { runs: number }[];
      }[];
    }>();
    ScorecardSchema.parse(card);
    const i1 = card.innings[0];
    if (i1 === undefined) throw new Error('no innings');
    expect(i1.score.runs).toBe(snap.score.runs);
    expect(i1.batting.reduce((a, b) => a + b.runs, 0) + i1.extras.total).toBe(i1.score.runs);
    expect((await get(`/api/matches/${s.publicId}?cycle=1`)).statusCode).toBe(200);
    expect((await get(`/api/matches/${s.publicId}?cycle=9`)).statusCode).toBe(404);
    expect((await get(`/api/matches/${s.publicId}?cycle=x`)).statusCode).toBe(400);
  });

  it('IT-19: 100 snapshots under concurrent deliveries each match the ball row at asOfSeq', async () => {
    const s = await createStream(h.pool);
    const sim = new Simulator({
      pool: h.pool,
      connectionString: process.env.DATABASE_URL as string,
      streamId: s.streamId,
      tickMs: 20,
      electionMs: 50,
      log: silent,
    });
    sim.start();
    try {
      while (sim.status.commits < 3) await sleep(20);
      let checked = 0;
      for (let k = 0; k < 100; k++) {
        const snap = (await get(`/api/matches/${s.publicId}`)).json<{
          asOfSeq: number;
          lastSeq: number;
          innings: number;
          score: BallDTO['score'];
        }>();
        expect(snap.asOfSeq).toBe(snap.lastSeq);
        const ball = (
          await get(`/api/matches/${s.publicId}/balls?since=${String(snap.asOfSeq - 1)}&limit=1`)
        ).json<{ balls: BallDTO[] }>().balls[0];
        expect(ball?.seq).toBe(snap.asOfSeq);
        if (
          ball !== undefined &&
          ball.innings === snap.innings &&
          snap.score.legalBalls + snap.score.runs > 0
        ) {
          expect(snap.score).toEqual(ball.score);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(80);
    } finally {
      await sim.stop();
    }
  }, 60_000);
});

describe('POST /api/matches/:id/simulate (§8.11)', () => {
  it('SEC-02: no token → 401, fan → 403', async () => {
    const s = await streamWithBalls(0);
    expect((await simulate(s.publicId, {}, null)).statusCode).toBe(401);
    const fan = await simulate(s.publicId, {}, fanToken);
    expect(fan.statusCode).toBe(403);
    expect(ErrorEnvelopeSchema.parse(fan.json()).error.code).toBe('FORBIDDEN');
    expect(await streamSeqs(h.pool, s.streamId)).toEqual([]);
  });

  it('admin: default one ball, count, forced outcome; response {balls, score}; audited', async () => {
    const s = await streamWithBalls(0);
    const one = await simulate(s.publicId);
    expect(one.statusCode).toBe(200);
    expect(SimulateResponseSchema.parse(one.json()).balls).toHaveLength(1);
    const three = SimulateResponseSchema.parse(
      (await simulate(s.publicId, { count: 3, outcome: '6' })).json(),
    );
    expect(three.balls.map((b) => b.seq)).toEqual([2, 3, 4]);
    expect(three.balls[0]?.runs.bat).toBe(6);
    expect(three.score.runs).toBe(three.balls[2]?.score.runs);
    const audit = await h.pool.query<{ details: { count: number; seqs: number[] } }>(
      "SELECT details FROM admin_audit_log WHERE action = 'simulate' AND target = $1 ORDER BY id",
      [s.publicId],
    );
    expect(audit.rows.map((r) => r.details.seqs)).toEqual([[1], [2, 3, 4]]);
  });

  it('W on a free hit → 409 OUTCOME_NOT_ALLOWED and nothing is written', async () => {
    const s = await streamWithBalls(0);
    await simulate(s.publicId, { outcome: 'Nb' });
    const res = await simulate(s.publicId, { outcome: 'W' });
    expect(res.statusCode).toBe(409);
    expect(ErrorEnvelopeSchema.parse(res.json()).error.code).toBe('OUTCOME_NOT_ALLOWED');
    expect(await streamSeqs(h.pool, s.streamId)).toEqual([1]);
  });

  it.each([[{ count: 0 }], [{ count: 31 }], [{ count: '2' }], [{ outcome: 'X' }]])(
    'invalid body %j → 400',
    async (body) => {
      const s = await streamWithBalls(0);
      expect((await simulate(s.publicId, body)).statusCode).toBe(400);
    },
  );

  it('unknown match → 404', async () => {
    expect((await simulate('nope')).statusCode).toBe(404);
  });

  it('IT-06: admin simulate on a non-leader instance interleaved with ticks keeps seqs contiguous', async () => {
    const s = await createStream(h.pool);
    const sim = new Simulator({
      pool: h.pool,
      connectionString: process.env.DATABASE_URL as string,
      streamId: s.streamId,
      tickMs: 15,
      electionMs: 50,
      log: silent,
    });
    sim.start();
    try {
      while (sim.status.commits < 2) await sleep(10);
      const responses = await Promise.all(
        Array.from({ length: 6 }, () => simulate(s.publicId, { count: 5 })),
      );
      for (const r of responses) expect(r.statusCode).toBe(200);
      const adminSeqs = responses.flatMap((r) =>
        SimulateResponseSchema.parse(r.json()).balls.map((b) => b.seq),
      );
      expect(new Set(adminSeqs).size).toBe(30);
      await sleep(100);
    } finally {
      await sim.stop();
    }
    const seqs = await streamSeqs(h.pool, s.streamId);
    expect(isContiguous(seqs)).toBe(true);
    expect(sim.status.commits).toBeGreaterThan(2);
    expect(seqs.length).toBe(sim.status.commits + 30);
  }, 60_000);
});

describe('ops endpoints', () => {
  it('/api/time returns a server clock; /api/ready reports db ok', async () => {
    const t = (await get('/api/time')).json<{ serverTime: number }>();
    expect(Math.abs(t.serverTime - Date.now())).toBeLessThan(5000);
    const r = await get('/api/ready');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ checks: { db: 'ok' } });
    expect(['ready', 'degraded']).toContain(r.json<{ status: string }>().status);
  });
});
