/**
 * The official contract against a running server (BASE_URL), using exactly the official request
 * bodies. Safe on the live site: it adds a few accounts, one prediction and one chat message.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  AskResponseSchema,
  AuthResponseSchema,
  BallDTOSchema,
  ChatResponseSchema,
  ErrorEnvelopeSchema,
  LeaderboardResponseSchema,
  MatchSnapshotSchema,
  MatchesResponseSchema,
  PredictionResponseSchema,
  PushKeyResponseSchema,
  ScorecardSchema,
  ServerFrameSchema,
  SimulateResponseSchema,
  SummaryResponseSchema,
  type BallDTO,
} from '@krikbuzz/shared';

const BASE = (process.env.CONTRACT_BASE_URL ?? '').replace(/\/$/, '');
const WS_BASE = BASE.replace(/^http/, 'ws');
const MATCH = process.env.CONTRACT_MATCH_ID ?? 'demo';
const PASSWORD = `contract-${randomUUID().slice(0, 12)}`;

interface Frame {
  type: string;
  seq?: number;
  [k: string]: unknown;
}

const json = async (
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> => {
  const res = await fetch(`${BASE}${path}`, init);
  return { status: res.status, body: await res.json() };
};
const post = (path: string, body: unknown, token?: string) =>
  json(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
const lastSeq = async () => {
  const { body } = await json('/api/matches');
  const m = MatchesResponseSchema.parse(body).matches.find((x) => x.id === MATCH);
  if (m === undefined) throw new Error(`${MATCH} not listed`);
  return m.lastSeq;
};

function open(query: string): Promise<{ ws: WebSocket; frames: Frame[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws?${query}`, { perMessageDeflate: false });
    const frames: Frame[] = [];
    ws.on('message', (d) => {
      const text = Buffer.isBuffer(d)
        ? d.toString('utf8')
        : Array.isArray(d)
          ? Buffer.concat(d).toString('utf8')
          : Buffer.from(new Uint8Array(d)).toString('utf8');
      frames.push(JSON.parse(text) as Frame);
    });
    ws.once('open', () => {
      resolve({ ws, frames });
    });
    ws.once('unexpected-response', (_r, res) => {
      reject(
        Object.assign(new Error(`HTTP ${String(res.statusCode)}`), { status: res.statusCode }),
      );
    });
    ws.once('error', reject);
  });
}
async function upgradeStatus(query: string): Promise<number> {
  try {
    const { ws } = await open(query);
    ws.close();
    return 101;
  } catch (err) {
    return (err as { status?: number }).status ?? -1;
  }
}
async function until(cond: () => boolean, timeoutMs = 15_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}
const newFan = async () => {
  const email = `contract-${randomUUID()}@example.com`;
  const r = await post('/api/auth/signup', { email, password: PASSWORD, name: 'Contract' });
  expect(r.status).toBe(200);
  return AuthResponseSchema.parse(r.body).token;
};
const codeOf = (body: unknown) => ErrorEnvelopeSchema.parse(body).error.code;
const balls = (frames: Frame[]) => frames.filter((f) => f.type === 'ball');

describe('official contract', () => {
  it('GET /api/health → 200 {"status":"ok"} exactly', async () => {
    const r = await json('/api/health');
    expect(r).toEqual({ status: 200, body: { status: 'ok' } });
  });

  it('signup and login with the exact official bodies → {token, user}', async () => {
    const email = `contract-${randomUUID()}@example.com`;
    const s = await post('/api/auth/signup', { email, password: PASSWORD, name: 'Contract' });
    expect(s.status).toBe(200);
    expect(Object.keys(s.body as object).sort()).toEqual(['token', 'user']);
    expect(AuthResponseSchema.parse(s.body).user).toMatchObject({ email, role: 'fan' });
    const l = await post('/api/auth/login', { email, password: PASSWORD });
    expect(l.status).toBe(200);
    expect(AuthResponseSchema.parse(l.body).user.email).toBe(email);
    const bad = await post('/api/auth/login', { email, password: `${PASSWORD}x` });
    expect(bad.status).toBe(401);
    expect(ErrorEnvelopeSchema.parse(bad.body).error.code).toBeTypeOf('string');
  });

  it('GET /api/matches → demo is live with the documented shape', async () => {
    const { status, body } = await json('/api/matches');
    expect(status).toBe(200);
    const demo = MatchesResponseSchema.parse(body).matches.find((m) => m.id === MATCH);
    expect(demo?.status).toBe('live');
  });

  it('the demo stream advances: at least one new ball within 3 s', async () => {
    const a = await lastSeq();
    await new Promise((r) => setTimeout(r, 3200));
    expect(await lastSeq()).toBeGreaterThan(a);
  });

  it('GET /balls?since: ascending, count = lastSeq − since, since=latest → [], invalid → 400', async () => {
    const last = await lastSeq();
    const since = Math.max(0, last - 5);
    const { status, body: raw } = await json(`/api/matches/${MATCH}/balls?since=${String(since)}`);
    expect(status).toBe(200);
    const body = raw as { balls: unknown[] };
    const seqs = body.balls.map((b) => BallDTOSchema.parse(b).seq);
    expect(seqs.slice(0, last - since)).toEqual(
      Array.from({ length: last - since }, (_, i) => since + i + 1),
    );
    const ahead = await json(`/api/matches/${MATCH}/balls?since=999999999`);
    expect(ahead).toEqual({ status: 200, body: { balls: [] } });
    for (const s of ['-1', 'abc']) {
      const r = await json(`/api/matches/${MATCH}/balls?since=${s}`);
      expect(r.status).toBe(400);
      expect(ErrorEnvelopeSchema.parse(r.body).error.code).toBe('VALIDATION_ERROR');
    }
    expect((await json('/api/matches/nope/balls')).status).toBe(404);
  });

  it('POST /simulate: no token → 401, fan → 403', async () => {
    expect((await post(`/api/matches/${MATCH}/simulate`, {})).status).toBe(401);
    const fan = await post('/api/auth/signup', {
      email: `contract-${randomUUID()}@example.com`,
      password: PASSWORD,
      name: 'Fan',
    });
    const token = AuthResponseSchema.parse(fan.body).token;
    const r = await post(`/api/matches/${MATCH}/simulate`, {}, token);
    expect(r.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(r.body).error.code).toBe('FORBIDDEN');
  });

  const adminEmail = process.env.CONTRACT_ADMIN_EMAIL;
  const adminPassword = process.env.CONTRACT_ADMIN_PASSWORD;
  it.skipIf(adminEmail === undefined || adminPassword === undefined)(
    'POST /simulate as admin → 200 {balls, score}',
    async () => {
      const l = await post('/api/auth/login', { email: adminEmail, password: adminPassword });
      const token = AuthResponseSchema.parse(l.body).token;
      const r = await post(`/api/matches/${MATCH}/simulate`, { count: 1 }, token);
      expect(r.status).toBe(200);
      expect(SimulateResponseSchema.parse(r.body).balls).toHaveLength(1);
    },
  );

  it('WS-C1/C4: plain client gets type:"ball" with integer seq, strictly +1; non-ball frames carry no seq', async () => {
    const { ws, frames } = await open(`matchId=${MATCH}&hello=1`);
    try {
      await until(() => balls(frames).length >= 2, 10_000);
    } finally {
      ws.close();
    }
    const seqs = balls(frames).map((f) => f.seq as number);
    expect(seqs.every((s) => Number.isInteger(s))).toBe(true);
    expect(seqs[1]).toBe((seqs[0] as number) + 1);
    for (const f of frames) {
      ServerFrameSchema.parse(f);
      if (f.type !== 'ball') expect(f).not.toHaveProperty('seq');
    }
  });

  it('WS-C2/C5: since = last − 5 replays exactly the missed balls in order, deep-equal to REST', async () => {
    const last = await lastSeq();
    const since = last - 5;
    const { ws, frames } = await open(`matchId=${MATCH}&since=${String(since)}`);
    try {
      await until(() => balls(frames).length >= 6, 10_000); // 5 missed + at least one live
    } finally {
      ws.close();
    }
    const got = balls(frames);
    expect(got.map((f) => f.seq)).toEqual(
      Array.from({ length: got.length }, (_, i) => since + i + 1),
    );
    const rest = await json(`/api/matches/${MATCH}/balls?since=${String(since)}&limit=5`);
    const strip = (b: Record<string, unknown>) => {
      const c = { ...b };
      for (const k of ['commentary', 'committedAt', 'broadcastAt', 'type'])
        Reflect.deleteProperty(c, k);
      return c;
    };
    expect(got.slice(0, 5).map((f) => strip(f))).toEqual(
      (rest.body as { balls: BallDTO[] }).balls.map((b) => strip(b)),
    );
  });

  it('WS-C3: unknown matchId → 404, bad since → 400', async () => {
    expect(await upgradeStatus('matchId=nope')).toBe(404);
    expect(await upgradeStatus(`matchId=${MATCH}&since=-1`)).toBe(400);
    expect(await upgradeStatus(`matchId=${MATCH}&since=abc`)).toBe(400);
  });

  it('POST /predictions {innings, over, bucket}: one per over, only the next over, signed in', async () => {
    const token = await newFan();
    const path = `/api/matches/${MATCH}/predictions`;
    // The over can start, or no over be open, between the two requests: then look again.
    const place = async () => {
      for (const until = Date.now() + 45_000; Date.now() < until;) {
        const snap = MatchSnapshotSchema.parse((await json(`/api/matches/${MATCH}`)).body);
        if (snap.eligible !== null) {
          const { innings, over } = snap.eligible;
          const body = { innings, over, bucket: '6-10' };
          const r = await post(path, body, token);
          if (r.status !== 409) return { r, body };
        }
        await new Promise((r) => setTimeout(r, 1_000));
      }
      throw new Error('no over could be predicted');
    };
    const { r, body } = await place();
    expect(r.status).toBe(200);
    expect(PredictionResponseSchema.parse(r.body).prediction).toMatchObject({
      ...body,
      status: 'pending',
    });
    const again = await post(path, { ...body, bucket: '11+' }, token);
    expect(again.status).toBe(409);
    expect((await post(path, { ...body, bucket: '7' }, token)).status).toBe(400);
    expect((await post(path, body)).status).toBe(401);
  }, 60_000);

  it('GET /leaderboard is public and ranked', async () => {
    const r = await json(`/api/matches/${MATCH}/leaderboard`);
    expect(r.status).toBe(200);
    const points = LeaderboardResponseSchema.parse(r.body).leaderboard.map((x) => x.points);
    expect(points).toEqual([...points].sort((a, b) => b - a));
  });

  it('POST /chat {text}: reaches a connected fan; abuse is 422; more than 5 in 10 s is 429', async () => {
    const token = await newFan();
    const path = `/api/matches/${MATCH}/chat`;
    const { ws, frames } = await open(`matchId=${MATCH}`);
    try {
      const r = await post(path, { text: 'Good luck to both teams' }, token);
      expect(r.status).toBe(200);
      const { message } = ChatResponseSchema.parse(r.body);
      await until(() => frames.some((f) => f.type === 'chat' && f.id === `m:${message.id}`), 2_000);
      const more = await Promise.all(
        Array.from({ length: 6 }, () => post(path, { text: 'f.u.c.k you umpire' }, token)),
      );
      expect(more.map((m) => m.status).sort()).toEqual([422, 422, 422, 422, 429, 429]);
      expect(codeOf(more.find((m) => m.status === 422)?.body)).toBe('MESSAGE_BLOCKED');
      await new Promise((res) => setTimeout(res, 500));
      expect(JSON.stringify(frames)).not.toContain('umpire');
    } finally {
      ws.close();
    }
    expect((await post(path, { text: 'hello' })).status).toBe(401);
  });

  it('POST /ask {question}: a grounded answer, and a refusal when the data cannot say', async () => {
    const path = `/api/matches/${MATCH}/ask`;
    const token = await newFan();
    const top = await post(path, { question: 'who is the top scorer?' }, token);
    expect(top.status).toBe(200);
    const { answer, evidence } = AskResponseSchema.parse(top.body);
    const card = ScorecardSchema.parse((await json(`/api/matches/${MATCH}/scorecard`)).body);
    const names = card.innings.flatMap((i) => i.batting.map((b) => b.name));
    expect(evidence.length > 0 ? names.some((n) => answer.includes(n)) : true).toBe(true);
    const no = await post(path, { question: 'who won the 2011 world cup?' }, token);
    expect(no.status).toBe(200);
    const refused = AskResponseSchema.parse(no.body);
    expect(refused.answer).toContain('You can ask about the score');
    expect(refused.answer).not.toMatch(/\d/);
    expect(refused.evidence).toEqual([]);
  });

  it('extras: innings highlights, alert key, and the files an installed app needs', async () => {
    const s = await json(`/api/matches/${MATCH}/summary`);
    expect(s.status).toBe(200);
    SummaryResponseSchema.parse(s.body);
    PushKeyResponseSchema.parse((await json('/api/push/key')).body);
    const app = await json('/manifest.webmanifest');
    expect(app.body).toMatchObject({ display: 'standalone', start_url: '/' });
    const sw = await fetch(`${BASE}/sw.js`);
    expect(sw.headers.get('content-type')).toContain('javascript');
    expect(sw.headers.get('cache-control')).toBe('no-cache');
  });

  it('GET /api/time and /api/ready', async () => {
    const t = await json('/api/time');
    expect(Math.abs((t.body as { serverTime: number }).serverTime - Date.now())).toBeLessThan(
      60_000,
    );
    const r = await json('/api/ready');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ready', checks: { db: 'ok', leader: true } });
  });
});
