import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AuthResponseSchema,
  InningsSummaryFrameSchema,
  PushKeyResponseSchema,
  SummaryResponseSchema,
  type SimulateBody,
} from '@krikbuzz/shared';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import type { LlmProvider, LlmRequest, LlmResult } from '../../src/modules/ai/provider.js';
import type { PushTarget } from '../../src/modules/push/sender.js';
import { commitDelivery, ensureCycle } from '../../src/modules/sim/commit.js';
import { highlightsOf, loadSummaryInnings } from '../../src/modules/summary/facts.js';
import { GOOD_PASSWORD, randomIp, uniqueEmail } from '../helpers/app.js';
import { openTestDb } from '../helpers/db.js';
import { createStream } from '../helpers/sim.js';
import { connect, startWsApp, type WsApp } from '../helpers/ws.js';

const REDIS = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
let h: DbHandle;
const open: { close(): Promise<void> }[] = [];
beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
});
afterEach(async () => {
  for (const x of open.splice(0).reverse()) await x.close();
  await h.pool.query('DELETE FROM push_subscriptions');
});
afterAll(() => h.close());

async function newStream() {
  const s = await createStream(h.pool);
  await ensureCycle(h.pool, s.streamId);
  return s;
}
async function start(options: Parameters<typeof startWsApp>[1] = {}): Promise<WsApp> {
  const w = await startWsApp(h, options);
  open.push(w);
  return w;
}
async function watch(w: WsApp, publicId: string) {
  const c = await connect(`${w.wsBase}/ws?matchId=${publicId}`);
  open.push(c);
  return c;
}
/** One ball the way the simulator and the admin route do it: commit, then deliver. */
async function bowl(w: WsApp, streamId: string, outcome?: SimulateBody['outcome']) {
  const d = await commitDelivery(h.pool, streamId, {
    source: 'admin',
    ...(outcome === undefined ? {} : { outcome }),
  });
  await w.app.deliver(d);
  return d;
}
async function untilInningsEnds(w: WsApp, streamId: string) {
  for (;;) {
    const d = await bowl(w, streamId);
    if (d.inningsEnded) return d;
  }
}
async function eventually<T>(read: () => Promise<T | null>, ms = 5_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v !== null) return v;
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('innings highlights (G2)', () => {
  const chooser = (ids: (offered: string[]) => string[]) => {
    const calls: string[][] = [];
    const llm: LlmProvider = {
      model: 'fake-1',
      generateJson<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
        const offered = Object.keys((JSON.parse(req.user) as { facts: object }).facts);
        calls.push(offered);
        const data = req.schema.parse({ ids: ids(offered) });
        return Promise.resolve({ ok: true, data, model: 'fake-1', latencyMs: 1, tokens: 1 });
      },
    };
    return { llm, calls };
  };
  const getSummary = async (w: WsApp, id: string) =>
    SummaryResponseSchema.parse(await (await fetch(`${w.base}/api/matches/${id}/summary`)).json())
      .summary;

  it('every fact offered agrees with the stored scorecard, over many innings', async () => {
    const s = await newStream();
    let innings = 0;
    while (innings < 6) {
      const d = await commitDelivery(h.pool, s.streamId, { source: 'admin' });
      if (!d.inningsEnded) continue;
      innings++;
      const loaded = await loadSummaryInnings(h.pool, d.inningsId);
      const facts = highlightsOf(loaded);
      const text = (id: string) => facts.find((f) => f.id === id)?.text ?? '';
      expect(facts.length).toBeGreaterThanOrEqual(3);
      const own = new Set(loaded.balls.map((b) => b.seq));
      for (const f of facts) {
        expect(f.evidenceSeqs.length, f.id).toBeGreaterThan(0);
        expect(f.evidenceSeqs.every((q) => own.has(q))).toBe(true);
      }
      const top = await h.pool.query<{ name: string; runs: number; balls: number }>(
        `SELECT p.short_name AS name, b.runs, b.balls FROM batting_stats b
           JOIN players p ON p.id = b.player_id WHERE b.innings_id = $1
          ORDER BY b.runs DESC, b.balls LIMIT 1`,
        [d.inningsId],
      );
      const t = top.rows[0];
      expect(text('top_scorer')).toContain(
        `top-scored with ${String(t?.runs)} off ${String(t?.balls)}`,
      );
      const bowler = await h.pool.query<{ wickets: number; runs: number }>(
        `SELECT wickets, runs_conceded AS runs FROM bowling_stats WHERE innings_id = $1
          ORDER BY wickets DESC, runs_conceded LIMIT 1`,
        [d.inningsId],
      );
      const b = bowler.rows[0];
      if (b !== undefined && b.wickets >= 2) {
        expect(text('best_bowler')).toContain(`with ${String(b.wickets)}/${String(b.runs)}.`);
      }
      const over = await h.pool.query<{ runs: number }>(
        'SELECT max(runs)::int AS runs FROM overs WHERE innings_id = $1',
        [d.inningsId],
      );
      const biggest = String(over.rows[0]?.runs);
      expect(text('biggest_over')).toMatch(new RegExp(`: ${biggest} runs?\\.$`));
      const row = await h.pool.query<{ runs: number; wickets: number; target: number | null }>(
        'SELECT runs, wickets, target FROM innings WHERE id = $1',
        [d.inningsId],
      );
      const i = row.rows[0];
      if (i === undefined) throw new Error('no innings');
      if (i.target === null)
        expect(text('total')).toContain(`${String(i.runs)}/${String(i.wickets)}`);
      else if (i.runs >= i.target) expect(text('result')).toContain(`down ${String(i.target)}`);
      else if (i.runs < i.target - 1) {
        expect(text('result')).toMatch(
          new RegExp(`lost by ${String(i.target - 1 - i.runs)} runs?`),
        );
      }
    }
  });

  it('when an innings ends the three the AI chose reach viewers and the API', async () => {
    const s = await newStream();
    const { llm, calls } = chooser((o) => o.slice(-3));
    const w = await start({ llm });
    const c = await watch(w, s.publicId);
    expect(await getSummary(w, s.publicId)).toBeNull();
    const d = await untilInningsEnds(w, s.streamId);
    await c.waitFor((x) => x.frames.some((f) => f.type === 'innings_summary'));
    const frame = InningsSummaryFrameSchema.parse(
      c.frames.find((f) => f.type === 'innings_summary'),
    );
    const facts = highlightsOf(await loadSummaryInnings(h.pool, d.inningsId));
    expect(calls).toHaveLength(1);
    expect(frame).toMatchObject({ innings: 1, cycle: 1, source: 'ai' });
    expect(frame.highlights.map((x) => x.text)).toEqual(facts.slice(-3).map((f) => f.text));
    expect(await getSummary(w, s.publicId)).toMatchObject({
      innings: 1,
      source: 'ai',
      highlights: frame.highlights,
    });
  });

  it('an id we never offered, a repeat, or no viewers: the rules choose and it says so', async () => {
    for (const bad of [
      (o: string[]) => [...o.slice(0, 2), 'hat_trick'],
      (o: string[]) => [...o.slice(0, 2), ...o.slice(0, 1)],
    ]) {
      const s = await newStream();
      const w = await start({ llm: chooser(bad).llm });
      await watch(w, s.publicId);
      const d = await untilInningsEnds(w, s.streamId);
      const got = await eventually(() => getSummary(w, s.publicId));
      const facts = highlightsOf(await loadSummaryInnings(h.pool, d.inningsId));
      expect(got.source).toBe('fallback');
      expect(got.highlights.map((x) => x.text)).toEqual(facts.slice(0, 3).map((f) => f.text));
    }
    const s = await newStream();
    const idle = chooser((o) => o.slice(0, 3));
    const w = await start({ llm: idle.llm });
    await untilInningsEnds(w, s.streamId);
    expect((await eventually(() => getSummary(w, s.publicId))).source).toBe('fallback');
    expect(idle.calls).toEqual([]);
  });
});

describe('wicket alerts', () => {
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
  const env = { VAPID_PUBLIC_KEY: 'P'.repeat(87), VAPID_PRIVATE_KEY: 'k'.repeat(43) };
  const address = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}-${randomUUID()}`;
  const call = (w: WsApp, method: 'POST' | 'DELETE', body: unknown) =>
    fetch(`${w.base}/api/push/subscriptions`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const saved = async () =>
    (await h.pool.query<{ endpoint: string }>('SELECT endpoint FROM push_subscriptions')).rows.map(
      (r) => r.endpoint,
    );

  it('a wicket reaches everyone who asked, other balls nobody, and dead addresses are dropped', async () => {
    const s = await newStream();
    const sent: { to: PushTarget; payload: string }[] = [];
    const w = await start({
      env,
      push: (to, payload) => {
        sent.push({ to, payload });
        if (to.endpoint.includes('broken')) return Promise.reject(new Error('no route'));
        return Promise.resolve(to.endpoint.includes('gone') ? 410 : 201);
      },
    });
    const key = PushKeyResponseSchema.parse(await (await fetch(`${w.base}/api/push/key`)).json());
    expect(key.publicKey).toBe(env.VAPID_PUBLIC_KEY);
    const [ok, gone, broken] = [address('ok'), address('gone'), address('broken')];
    for (const endpoint of [ok, gone, broken, ok]) {
      expect((await call(w, 'POST', { endpoint, keys })).status).toBe(200);
    }
    await bowl(w, s.streamId, '4');
    const d = await bowl(w, s.streamId, 'W');
    await eventually(async () => ((await saved()).length === 2 ? true : null));
    expect(sent.map((x) => x.to.endpoint).sort()).toEqual([ok, gone, broken].sort());
    expect(sent[0]?.to.keys).toEqual(keys);
    const ball = await h.pool.query<{ name: string; runs: number; wickets: number }>(
      `SELECT p.short_name AS name, b.team_runs_after AS runs, b.team_wickets_after AS wickets
         FROM balls b JOIN players p ON p.id = b.dismissed_id WHERE b.id = $1`,
      [d.ballId],
    );
    const b = ball.rows[0];
    const alert = JSON.parse(sent[0]?.payload ?? '') as { title: string; body: string };
    expect(alert.title).toContain(`Wicket! ${String(b?.name)} `);
    expect(alert.body).toContain(`${String(b?.runs)}/${String(b?.wickets)} after 0.2 overs.`);

    expect((await call(w, 'DELETE', { endpoint: ok })).status).toBe(200);
    expect(await saved()).toEqual([broken]);
  });

  it('alerts end by themselves after a few hours', async () => {
    const s = await newStream();
    let sent = 0;
    const w = await start({ env, push: () => Promise.resolve(++sent && 201) });
    await call(w, 'POST', { endpoint: address('old'), keys });
    await h.pool.query(
      "UPDATE push_subscriptions SET created_at = now() - interval '3 hours 1 minute'",
    );
    await bowl(w, s.streamId, 'W');
    await w.app.deliver(
      await commitDelivery(h.pool, s.streamId, { source: 'admin', outcome: '0' }),
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toBe(0);
  });

  it('refuses addresses that are not a browser push service, and works without keys', async () => {
    const w = await start({ env, push: () => Promise.resolve(201) });
    for (const endpoint of [
      'http://fcm.googleapis.com/x',
      'https://localhost/x',
      'https://169.254.169.254/latest',
      'https://fcm.googleapis.com.evil.example/x',
      'https://fcm.googleapis.com:8443/x',
      'https://me@fcm.googleapis.com/x',
      'https://push.apple.com.evil.example/x',
    ]) {
      expect((await call(w, 'POST', { endpoint, keys })).status, endpoint).toBe(400);
    }
    expect(
      (await call(w, 'POST', { endpoint: address('x'), keys: { ...keys, auth: 'x' } })).status,
    ).toBe(400);
    expect(await saved()).toEqual([]);
    const off = await start();
    expect(await (await fetch(`${off.base}/api/push/key`)).json()).toMatchObject({
      publicKey: null,
    });
    expect((await call(off, 'POST', { endpoint: address('x'), keys })).status).toBe(404);
  });
});

describe('two servers (G1)', () => {
  /** PostgreSQL paths are slowed right down, so what arrives in time came through Redis. */
  const viaRedisOnly = { reconcileMs: 60_000, notifyGraceMs: 60_000 };
  const two = async (redis: string, realtime = {}) =>
    [
      await start({ env: { REDIS_URL: redis, INSTANCE_ID: 'api-1' }, realtime }),
      await start({ env: { REDIS_URL: redis, INSTANCE_ID: 'api-2' }, realtime }),
    ] as const;

  it('balls and chat from one server reach fans on the other through Redis, once and in order', async () => {
    const s = await newStream();
    const [a, b] = await two(REDIS, viaRedisOnly);
    const [onA, onB] = [await watch(a, s.publicId), await watch(b, s.publicId)];
    for (let i = 0; i < 10; i++) await bowl(a, s.streamId);
    await onB.waitFor((c) => c.balls().length >= 10, 3_000);
    expect(onB.seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const plain = (c: typeof onA) => c.balls().map((f) => ({ ...f, broadcastAt: null }));
    expect(plain(onB)).toEqual(plain(onA));

    // A ball by the other server too: the order still holds on both.
    await bowl(b, s.streamId);
    await onA.waitFor((c) => c.seqs().at(-1) === 11, 3_000);

    const signup = await fetch(`${b.base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': randomIp() },
      body: JSON.stringify({ email: uniqueEmail(), password: GOOD_PASSWORD, name: 'Asha' }),
    });
    const { token } = AuthResponseSchema.parse(await signup.json());
    const chat = await fetch(`${b.base}/api/matches/${s.publicId}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: 'What a catch' }),
    });
    expect(chat.status).toBe(200);
    const isChat = (f: { type: string }) => f.type === 'chat';
    await onA.waitFor((c) => c.frames.some(isChat), 3_000);
    await onB.waitFor((c) => c.frames.some(isChat), 3_000);
    await new Promise((r) => setTimeout(r, 200));
    for (const c of [onA, onB]) expect(c.frames.filter(isChat)).toHaveLength(1);
    // Over events travel as well, and nobody gets one twice.
    for (const c of [onA, onB]) {
      const ids = c.frames.flatMap((f) => (f.id === undefined ? [] : [f.id]));
      expect(ids.some((id) => id.startsWith('pw:'))).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('each server knows when the other has viewers, so either may ask the AI', async () => {
    const s = await newStream();
    const [a, b] = await two(REDIS);
    await watch(a, s.publicId);
    await eventually(
      () =>
        Promise.resolve(b.app.hub?.watchedStreams().includes(s.streamId) === true ? true : null),
      8_000,
    );
  });

  it('without Redis both start, and every ball still arrives in under a second', async () => {
    const s = await newStream();
    const [a, b] = await two('redis://127.0.0.1:1');
    const onB = await watch(b, s.publicId);
    for (let i = 1; i <= 5; i++) {
      const t = Date.now();
      await bowl(a, s.streamId);
      await onB.waitFor((c) => c.seqs().at(-1) === i, 1_000);
      expect(Date.now() - t).toBeLessThan(1_000);
    }
  });
});
