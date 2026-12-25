import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AuthResponseSchema,
  ErrorEnvelopeSchema,
  LeaderboardResponseSchema,
  MyPredictionsResponseSchema,
  PredictionResponseSchema,
  ServerFrameSchema,
  type Bucket,
  type EligibleWindow,
  type SimulateBody,
} from '@krikbuzz/shared';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import { HttpError } from '../../src/lib/errors.js';
import { submitPrediction } from '../../src/modules/predictions/service.js';
import {
  commitDelivery,
  ensureCycle,
  type CommittedDelivery,
} from '../../src/modules/sim/commit.js';
import { GOOD_PASSWORD, randomIp, uniqueEmail } from '../helpers/app.js';
import { openTestDb } from '../helpers/db.js';
import { createStream } from '../helpers/sim.js';
import { connect, startWsApp, type WsApp } from '../helpers/ws.js';

type Outcome = SimulateBody['outcome'];
interface Stream {
  streamId: string;
  publicId: string;
}
interface Fan {
  id: string;
  token: string;
}

let h: DbHandle;
let w: WsApp;
let fans: Fan[];

async function signup(name: string): Promise<Fan> {
  const res = await w.app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    remoteAddress: randomIp(),
    payload: { email: uniqueEmail(), password: GOOD_PASSWORD, name },
  });
  const { token, user } = AuthResponseSchema.parse(res.json());
  return { id: user.id, token };
}
const fan = (i: number): Fan => fans[i] as Fan;

beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
  w = await startWsApp(h);
  fans = [await signup('Asha'), await signup('Bala'), await signup('Chitra')];
});
afterAll(async () => {
  await w.close();
  await h.close();
});

async function newStream(): Promise<Stream> {
  const s = await createStream(h.pool);
  await ensureCycle(h.pool, s.streamId);
  return s;
}
const ball = (s: Stream, outcome?: Outcome) =>
  commitDelivery(h.pool, s.streamId, {
    source: 'admin',
    ...(outcome === undefined ? {} : { outcome }),
  });
async function play(s: Stream, outcomes: Outcome[]): Promise<CommittedDelivery> {
  let last: CommittedDelivery | undefined;
  for (const o of outcomes) last = await ball(s, o);
  return last as CommittedDelivery;
}
const over = (o: Outcome): Outcome[] => Array.from({ length: 6 }, () => o);

const predict = (s: Stream, body: unknown, token: string | null = fan(0).token) =>
  w.app.inject({
    method: 'POST',
    url: `/api/matches/${s.publicId}/predictions`,
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    payload: body as Record<string, unknown>,
  });
const get = (url: string, token?: string) =>
  w.app.inject({
    method: 'GET',
    url,
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
const mine = async (s: Stream, token = fan(0).token) => {
  const res = await get(`/api/matches/${s.publicId}/predictions/me`, token);
  expect(res.statusCode).toBe(200);
  return MyPredictionsResponseSchema.parse(res.json());
};
const board = async (s: Stream, query = '', token?: string) => {
  const res = await get(`/api/matches/${s.publicId}/leaderboard${query}`, token);
  expect(res.statusCode).toBe(200);
  return LeaderboardResponseSchema.parse(res.json());
};
const errorOf = (res: { json: () => unknown }) => ErrorEnvelopeSchema.parse(res.json()).error;
const stored = async (s: Stream) =>
  (
    await h.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM predictions p JOIN matches m ON m.id = p.match_id
        WHERE m.stream_id = $1`,
      [s.streamId],
    )
  ).rows[0]?.n;

/** Users inserted directly: race tests need many of them and no password hashing. */
async function insertUsers(n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, () => randomUUID());
  await h.pool.query(
    `INSERT INTO users (id, email, name, password_hash)
     SELECT id, id || '@example.com', 'Racer', 'x' FROM unnest($1::uuid[]) AS id`,
    [ids],
  );
  return ids;
}
const attempt = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (err) {
    if (err instanceof HttpError) return err.code;
    throw err;
  }
};

describe('POST /api/matches/:id/predictions (§8.7)', () => {
  it('PR-01: the exact official body for the next over → 200', async () => {
    const s = await newStream();
    const res = await predict(s, { innings: 1, over: 0, bucket: '6-10' });
    expect(res.statusCode).toBe(200);
    expect(PredictionResponseSchema.parse(res.json()).prediction).toMatchObject({
      matchId: s.publicId,
      cycle: 1,
      innings: 1,
      over: 0,
      bucket: '6-10',
      status: 'pending',
    });
  });

  it('PR-02: a second prediction for the over → 409 and the first one is kept', async () => {
    const s = await newStream();
    await predict(s, { innings: 1, over: 0, bucket: '0-5' });
    const res = await predict(s, { innings: 1, over: 0, bucket: '11+' });
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toMatchObject({
      code: 'ALREADY_PREDICTED',
      details: { prediction: { bucket: '0-5' } },
    });
    expect(await stored(s)).toBe(1);
  });

  it('PR-03: 20 identical requests at once → one 200, nineteen 409, one row', async () => {
    const s = await newStream();
    const res = await Promise.all(
      Array.from({ length: 20 }, () => predict(s, { innings: 1, over: 0, bucket: '0-5' })),
    );
    const codes = res.map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, ...Array.from({ length: 19 }, () => 409)]);
    expect(await stored(s)).toBe(1);
  });

  it('a started over → 409 OVER_LOCKED; the over after the next → 409 OVER_NOT_ELIGIBLE', async () => {
    const s = await newStream();
    await ball(s, '1');
    const locked = await predict(s, { innings: 1, over: 0, bucket: '0-5' });
    expect(locked.statusCode).toBe(409);
    expect(errorOf(locked)).toMatchObject({
      code: 'OVER_LOCKED',
      details: { eligible: { cycle: 1, innings: 1, over: 1 } },
    });
    const early = await predict(s, { innings: 1, over: 2, bucket: '0-5' });
    expect(early.statusCode).toBe(409);
    expect(errorOf(early).code).toBe('OVER_NOT_ELIGIBLE');
    expect((await predict(s, { innings: 1, over: 1, bucket: '0-5' })).statusCode).toBe(200);
  });

  it.each(['Wd', 'Nb'] as const)(
    'PR-05/06: a first delivery of %s locks the over',
    async (first) => {
      const s = await newStream();
      await ball(s, first);
      expect(errorOf(await predict(s, { innings: 1, over: 0, bucket: '0-5' })).code).toBe(
        'OVER_LOCKED',
      );
      expect((await mine(s)).eligible).toMatchObject({ innings: 1, over: 1 });
    },
  );

  it('PR-13/17: bad bodies → 400, no or bad token → 401, unknown match → 404', async () => {
    const s = await newStream();
    const good = { innings: 1, over: 0, bucket: '0-5' };
    for (const bad of [
      { over: 0, bucket: '0-5' },
      { innings: 1, bucket: '0-5' },
      { innings: 1, over: 0 },
      { ...good, over: 20 },
      { ...good, over: -1 },
      { ...good, innings: 3 },
      { ...good, bucket: '5-10' },
    ]) {
      const res = await predict(s, bad);
      expect(res.statusCode).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
    }
    expect((await predict(s, good, null)).statusCode).toBe(401);
    expect((await predict(s, good, 'not-a-token')).statusCode).toBe(401);
    expect((await predict({ ...s, publicId: 'nope' }, good)).statusCode).toBe(404);
    expect(await stored(s)).toBe(0);
  });

  it('PR-15: during innings 2, over 19 no over can be predicted', async () => {
    const s = await newStream();
    const match = await h.pool.query<{ id: string }>(
      'SELECT current_match_id AS id FROM match_streams WHERE id = $1',
      [s.streamId],
    );
    await h.pool.query("UPDATE overs SET status = 'void' WHERE match_id = $1", [match.rows[0]?.id]);
    const res = await predict(s, { innings: 2, over: 19, bucket: '0-5' });
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toMatchObject({
      code: 'OVER_NOT_ELIGIBLE',
      details: { eligible: null },
    });
  });
});

describe('locking races (§10.3)', () => {
  it('PR-04: no prediction is stored once the over has its first ball', async () => {
    const users = await insertUsers(20);
    const s = await newStream();
    for (let round = 0; round < 12; round++) {
      const w0 = (await mine(s)).eligible as EligibleWindow;
      const results = await Promise.all([
        ...users.map((u, i) =>
          attempt(
            submitPrediction(h.pool, s.publicId, u, {
              innings: w0.innings,
              over: w0.over,
              bucket: (['0-5', '6-10', '11+'] as const)[i % 3] as Bucket,
            }),
          ),
        ),
        ball(s, '1').then(() => 'ball'),
      ]);
      const allowed = new Set(['ok', 'OVER_LOCKED', 'ball']);
      expect(results.filter((r) => !allowed.has(r))).toEqual([]);
      const rows = await h.pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM predictions WHERE over_id = $1',
        [w0.windowId],
      );
      expect(rows.rows[0]?.n).toBe(results.filter((r) => r === 'ok').length);
      for (let k = 0; k < 5; k++) await ball(s, '0'); // finish the over
    }
    const unscored = await h.pool.query(
      `SELECT p.id FROM predictions p JOIN overs o ON o.id = p.over_id JOIN matches m ON m.id = p.match_id
        LEFT JOIN prediction_results r ON r.prediction_id = p.id
       WHERE m.stream_id = $1 AND o.status = 'settled' AND r.prediction_id IS NULL`,
      [s.streamId],
    );
    expect(unscored.rowCount).toBe(0);
  });

  it('PR-08: a prediction waiting on the ball that starts a new match gets a clean 409', async () => {
    const s = await newStream();
    while (!(await ball(s, 'W')).inningsEnded);
    const before = (await mine(s)).eligible as EligibleWindow;
    expect(before).toMatchObject({ innings: 2, over: 0 });
    const [user] = await insertUsers(1);

    // Hold the stream lock as a delivery would, let the prediction queue behind it, then
    // roll the cycle over before releasing the lock.
    const c = await h.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM match_streams WHERE id = $1 FOR UPDATE', [s.streamId]);
      const waiting = attempt(
        submitPrediction(h.pool, s.publicId, user as string, {
          innings: 2,
          over: 0,
          bucket: '0-5',
          cycle: 1,
        }),
      );
      const other = await newStream(); // a complete match row to roll over to
      const next = randomUUID();
      await c.query(
        `INSERT INTO matches (id, stream_id, cycle_no, team_a_id, team_b_id, batting_first_id, toss_winner_id, seed)
         SELECT $1, $2, 2, team_a_id, team_b_id, batting_first_id, toss_winner_id, seed
           FROM matches WHERE stream_id = $3`,
        [next, s.streamId, other.streamId],
      );
      await c.query('UPDATE match_streams SET current_match_id = $2 WHERE id = $1', [
        s.streamId,
        next,
      ]);
      await new Promise((r) => setTimeout(r, 150));
      await c.query('COMMIT');
      expect(await waiting).toBe('STALE_CYCLE');
    } finally {
      c.release();
    }
    expect(await stored(s)).toBe(0);
  });
});

describe('scoring and the leaderboard (§8.8, §10.4)', () => {
  it('awards 10, 3 and 0 points and ranks the fans', async () => {
    const s = await newStream();
    const buckets: Bucket[] = ['0-5', '6-10', '11+'];
    for (const [i, bucket] of buckets.entries()) {
      expect((await predict(s, { innings: 1, over: 0, bucket }, fan(i).token)).statusCode).toBe(
        200,
      );
    }
    expect((await board(s)).leaderboard).toEqual([]);
    const last = await play(s, over('0')); // six dots: 0 runs → 0-5

    const b = await board(s, '', fan(1).token);
    expect(b).toMatchObject({ cycle: 1, leaderboardVersion: last.seq, me: { rank: 2, points: 3 } });
    expect(b.leaderboard).toEqual([
      { rank: 1, userId: fan(0).id, name: 'Asha', points: 10, exact: 1, adjacent: 0, settled: 1 },
      { rank: 2, userId: fan(1).id, name: 'Bala', points: 3, exact: 0, adjacent: 1, settled: 1 },
      { rank: 3, userId: fan(2).id, name: 'Chitra', points: 0, exact: 0, adjacent: 0, settled: 1 },
    ]);
    expect((await mine(s, fan(1).token)).predictions[0]).toMatchObject({
      status: 'settled',
      result: { points: 3, outcome: 'adjacent', runs: 0, bucket: '0-5' },
    });
  });

  it('PR-16: equal points go to whoever got there first; full ties share a rank', async () => {
    const s = await newStream();
    await predict(s, { innings: 1, over: 0, bucket: '0-5' }, fan(2).token);
    await play(s, over('0'));
    for (const i of [0, 1]) await predict(s, { innings: 1, over: 1, bucket: '0-5' }, fan(i).token);
    await play(s, over('0'));
    const { leaderboard } = await board(s);
    expect(leaderboard.map((r) => [r.rank, r.name])).toEqual([
      [1, 'Chitra'],
      [2, 'Asha'],
      [2, 'Bala'],
    ]);
    expect((await board(s, '?limit=1')).leaderboard).toHaveLength(1);
  });

  it('PR-12: an over that is never bowled is void: no points, not counted', async () => {
    const s = await newStream();
    let d = await ball(s, 'W');
    let predicted = -1;
    while (!d.inningsEnded) {
      const e = (await mine(s)).eligible as EligibleWindow;
      if (e.innings === 1 && e.over !== predicted) {
        await predict(s, { innings: 1, over: e.over, bucket: '0-5' });
        predicted = e.over;
      }
      d = await ball(s, 'W');
    }
    const me = await mine(s);
    expect(me.predictions[0]).toMatchObject({
      innings: 1,
      over: predicted,
      status: 'void',
      result: { points: 0, outcome: 'void', runs: null, bucket: null },
    });
    expect(me.eligible).toMatchObject({ innings: 2, over: 0 });
    const settled = me.predictions.filter((p) => p.status === 'settled').length;
    expect((await board(s)).leaderboard[0]?.settled).toBe(settled);
  });

  it('a new match opens its own window and leaderboard; the old one stays readable', async () => {
    const s = await newStream();
    await predict(s, { innings: 1, over: 0, bucket: '0-5' });
    await play(s, over('0'));
    while (!(await ball(s, 'W')).matchEnded);
    const stale = await predict(s, { innings: 1, over: 0, bucket: '0-5', cycle: 1 });
    expect(errorOf(stale)).toMatchObject({ code: 'STALE_CYCLE', details: { cycle: 2 } });
    expect((await mine(s)).eligible).toMatchObject({ cycle: 2, innings: 1, over: 0 });
    expect(await board(s)).toMatchObject({ cycle: 2, leaderboard: [], leaderboardVersion: 0 });
    expect((await board(s, '?cycle=1')).leaderboard[0]).toMatchObject({ points: 10 });
    expect((await get(`/api/matches/${s.publicId}/leaderboard?cycle=9`)).statusCode).toBe(404);
  });

  it('is public, ignores a bad token, and rejects a bad limit', async () => {
    const s = await newStream();
    expect(await board(s)).not.toHaveProperty('me');
    expect(await board(s, '', 'expired')).not.toHaveProperty('me');
    expect((await get(`/api/matches/${s.publicId}/leaderboard?limit=101`)).statusCode).toBe(400);
    expect((await get(`/api/matches/${s.publicId}/predictions/me`)).statusCode).toBe(401);
  });

  it('the match snapshot carries the same eligible window', async () => {
    const s = await newStream();
    await ball(s, '1');
    const snap = (await get(`/api/matches/${s.publicId}`)).json<{ eligible: unknown }>();
    expect(snap.eligible).toEqual((await mine(s)).eligible);
  });
});

describe('live events (§9.6)', () => {
  it('sends window and leaderboard frames after the ball that caused them', async () => {
    const s = await newStream();
    await predict(s, { innings: 1, over: 0, bucket: '0-5' });
    const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=0`);
    for (const o of over('0')) await w.app.hub?.publishCommitted(await ball(s, o));
    await c.waitFor((x) => x.frames.some((f) => f.type === 'leaderboard'));

    const events = c.frames.filter((f) => f.type !== 'ball');
    expect(events.map((f) => f.id)).toEqual([
      'pw:1:1:0:locked',
      'pw:1:1:1:open',
      'pw:1:1:0:settled',
      'lb:1:1:0',
    ]);
    for (const f of events) {
      ServerFrameSchema.parse(f);
      expect(f).not.toHaveProperty('seq');
    }
    expect(events[0]).toMatchObject({ runs: null, atBallSeq: 1, eligible: { over: 1 } });
    expect(events[2]).toMatchObject({ runs: 0, bucket: '0-5', atBallSeq: 6 });
    expect(events[3]).toMatchObject({
      leaderboardVersion: 6,
      settled: { innings: 1, over: 0 },
      top: [{ rank: 1, userId: fan(0).id, name: 'Asha', points: 10 }],
    });
    const index = (id: string) => c.frames.findIndex((f) => f.id === id);
    expect(index('pw:1:1:0:locked')).toBeGreaterThan(c.frames.findIndex((f) => f.seq === 1));
    expect(index('pw:1:1:0:settled')).toBeGreaterThan(c.frames.findIndex((f) => f.seq === 6));
    await c.close();
  });

  it('announces the void window and the first window of the next innings and match', async () => {
    const s = await newStream();
    const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}&since=0&types=prediction_window`);
    let d: CommittedDelivery;
    do {
      d = await ball(s, 'W');
      await w.app.hub?.publishCommitted(d);
    } while (!d.matchEnded);
    await c.waitFor((x) => x.frames.some((f) => f.id === 'pw:2:1:0:open'));
    const ids = c.frames.map((f) => f.id);
    expect(ids).toContain('pw:1:2:0:open');
    expect(ids.some((id) => /^pw:1:1:\d+:void$/.test(id ?? ''))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(c.frames.at(-1)).toMatchObject({ eligible: { cycle: 2, innings: 1, over: 0 } });
    await c.close();
  });
});
