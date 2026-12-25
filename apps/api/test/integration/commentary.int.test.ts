import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AuthResponseSchema,
  BallsResponseSchema,
  type NonBallEvent,
  type SimulateBody,
} from '@krikbuzz/shared';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import { AiGateway } from '../../src/modules/ai/gateway.js';
import type { LlmProvider, LlmRequest, LlmResult } from '../../src/modules/ai/provider.js';
import { loadFacts, type CommentaryFacts } from '../../src/modules/commentary/facts.js';
import { eligible, render, selectByRule } from '../../src/modules/commentary/templates.js';
import { CommentaryWorker } from '../../src/modules/commentary/worker.js';
import {
  commitDelivery,
  ensureCycle,
  type CommittedDelivery,
} from '../../src/modules/sim/commit.js';
import { GOOD_PASSWORD, randomIp, uniqueEmail } from '../helpers/app.js';
import { openTestDb } from '../helpers/db.js';
import { createStream } from '../helpers/sim.js';
import { connect, startWsApp } from '../helpers/ws.js';

interface Ball {
  seq: number;
  lines: Record<string, string>;
  clauses: Record<string, string>;
}
interface Item {
  seq: number;
  templateId: string;
  clauseId: string;
}
type Answer = (balls: Ball[]) => Item[] | 'hang' | 'fail' | { afterMs: number };

const first = (o: Record<string, string>) => Object.keys(o)[0] ?? 'none';
const goodChoice = (balls: Ball[]): Item[] =>
  balls.map((b) => ({ seq: b.seq, templateId: first(b.lines), clauseId: 'none' }));

/** An AI that answers from the request, or misbehaves on purpose. */
class FakeAi implements LlmProvider {
  readonly model = 'fake-1';
  requests: Ball[][] = [];
  inFlight = 0;
  maxInFlight = 0;
  constructor(private readonly answer: Answer) {}

  async generateJson<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
    const { balls } = JSON.parse(req.user) as { balls: Ball[] };
    this.requests.push(balls);
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    const started = Date.now();
    try {
      let a = this.answer(balls);
      if (a === 'fail') return { ok: false, reason: 'unavailable' };
      if (a === 'hang' || !Array.isArray(a)) {
        const ms = a === 'hang' ? req.deadlineMs : Math.min(a.afterMs, req.deadlineMs);
        const late = a === 'hang' || a.afterMs > req.deadlineMs;
        const aborted = await new Promise<boolean>((r) => {
          const t = setTimeout(() => {
            r(false);
          }, ms);
          req.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            r(true);
          });
        });
        if (aborted) return { ok: false, reason: 'unavailable' };
        if (late) return { ok: false, reason: 'timeout' };
        a = goodChoice(balls);
      }
      return {
        ok: true,
        data: req.schema.parse({ items: a }),
        model: this.model,
        latencyMs: Date.now() - started,
        tokens: 100,
      };
    } finally {
      this.inFlight--;
    }
  }
}

let h: DbHandle;
const running: CommentaryWorker[] = [];
beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((w) => w.stop()));
  // Leave no job behind for the next test's worker.
  await h.pool.query(`UPDATE outbox_events
    SET status = 'done', leased_by = NULL, lease_token = NULL, lease_until = NULL`);
});
afterAll(() => h.close());

type Outcome = SimulateBody['outcome'];
async function newStream() {
  const s = await createStream(h.pool);
  await ensureCycle(h.pool, s.streamId);
  return s;
}
const bowl = (streamId: string, outcome?: Outcome): Promise<CommittedDelivery> =>
  commitDelivery(h.pool, streamId, {
    source: 'admin',
    ...(outcome === undefined ? {} : { outcome }),
  });

function startWorker(
  llm: LlmProvider,
  watched: string[],
  options: { deadlineMs?: number; instanceId?: string; aiBalls?: 'key' | 'all' } = {},
) {
  const sent: (NonBallEvent & { type: 'commentary' })[] = [];
  const warnings: string[] = [];
  const gateway = new AiGateway({
    provider: llm,
    dailyRequests: 1e6,
    dailyTokens: 1e9,
    requestsPerMinute: 1e6,
  });
  const worker = new CommentaryWorker({
    pool: h.pool,
    gateway,
    instanceId: options.instanceId ?? 'w1',
    log: { warn: (_o, m) => warnings.push(m ?? '') },
    watchedStreams: () => watched,
    publish: (_id, ev) => {
      if (ev.type === 'commentary') sent.push(ev);
    },
    deadlineMs: options.deadlineMs ?? 8_000,
    maxBatch: 3,
    aiBalls: options.aiBalls ?? 'all',
    pollMs: 20,
  });
  worker.start();
  running.push(worker);
  return { worker, sent, warnings, gateway };
}

interface Row {
  seq: number;
  text: string;
  source: 'ai' | 'fallback';
  model: string | null;
  template_id: string;
  delay_ms: number;
}
const rows = async (streamId: string): Promise<Row[]> =>
  (
    await h.pool.query<Row>(
      `SELECT c.seq, c.text, c.source, c.model, c.template_id,
              (extract(epoch FROM c.created_at - b.recorded_at) * 1000)::float8 AS delay_ms
         FROM ai_commentary c JOIN balls b ON b.id = c.ball_id
        WHERE c.stream_id = $1 ORDER BY c.seq`,
      [streamId],
    )
  ).rows;
async function waitRows(streamId: string, count: number, timeoutMs = 10_000): Promise<Row[]> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const r = await rows(streamId);
    if (r.length >= count) return r;
    if (Date.now() > until) throw new Error(`only ${String(r.length)} of ${String(count)} lines`);
    await new Promise((res) => setTimeout(res, 20));
  }
}
async function factsFor(d: CommittedDelivery): Promise<CommentaryFacts> {
  const f = (await loadFacts(h.pool, [d.ballId])).get(d.ballId);
  if (f === undefined) throw new Error('no facts');
  return f.facts;
}

describe('template library', () => {
  it('every allowed line of a whole match is true to the stored ball and fits the column', async () => {
    const s = await newStream();
    let last = await bowl(s.streamId);
    while (!last.matchEnded) last = await bowl(s.streamId);
    const ids = await h.pool.query<{ id: number }>('SELECT id FROM balls WHERE stream_id = $1', [
      s.streamId,
    ]);
    const all = [
      ...(
        await loadFacts(
          h.pool,
          ids.rows.map((r) => r.id),
        )
      ).values(),
    ];
    expect(all.length).toBe(last.seq);
    const ends = all.filter((a) => a.facts.end !== null);
    expect(ends.length).toBe(2);
    for (const { facts: f } of all) {
      const { lines, clauses } = eligible(f);
      expect(lines.length, f.event).toBeGreaterThanOrEqual(2);
      for (const l of lines) {
        for (const c of [null, ...clauses]) {
          const text = render(f, l.id, c?.id ?? null)?.text ?? '';
          expect(text.length).toBeGreaterThan(5);
          expect(text.length).toBeLessThanOrEqual(200);
          expect(text).not.toMatch(/undefined|null|NaN/);
        }
      }
      expect(selectByRule(f).text.length).toBeLessThanOrEqual(200);
    }
    // Over totals and scores in the text are the real ones.
    const over = all.find((a) => a.facts.overDone !== null && a.facts.end === null);
    const check = await h.pool.query<{ runs: number }>(
      `SELECT sum(o.total_runs)::int AS runs FROM balls b JOIN balls o
          ON o.innings_id = b.innings_id AND o.over_index = b.over_index WHERE b.id = $1`,
      [over?.ballId],
    );
    expect(over?.facts.overDone?.runs).toBe(check.rows[0]?.runs);
  });

  it('refuses ids that do not fit the ball', async () => {
    const s = await newStream();
    const f = await factsFor(await bowl(s.streamId, '4'));
    expect(render(f, 'six.big', null)).toBeNull();
    expect(render(f, 'four.freehit', null)).toBeNull();
    expect(render(f, 'four.moves', 'milestone.100')).toBeNull();
    expect(render(f, 'four.moves', null)?.text).toContain(f.batter);
  });
});

describe('commentary worker', () => {
  it('uses the AI choice, says so, and sends it once', async () => {
    const s = await newStream();
    const ai = new FakeAi(goodChoice);
    const { sent } = startWorker(ai, [s.streamId]);
    await bowl(s.streamId, '6');
    const [row] = await waitRows(s.streamId, 1);
    expect(row).toMatchObject({ source: 'ai', model: 'fake-1', template_id: 'six.big' });
    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toEqual([
      expect.objectContaining({ id: 'c:1', ballSeq: 1, source: 'ai', text: row?.text }),
    ]);
  });

  it('never calls the AI when nobody is watching, but every ball still gets a line', async () => {
    const s = await newStream();
    const ai = new FakeAi(goodChoice);
    startWorker(ai, []);
    for (let i = 0; i < 8; i++) await bowl(s.streamId);
    const r = await waitRows(s.streamId, 8);
    expect(r.every((x) => x.source === 'fallback' && x.model === null)).toBe(true);
    expect(ai.requests).toEqual([]);
  });

  it('on a small quota only wickets, fours and sixes go to the AI; the rest get a line at once', async () => {
    const s = await newStream();
    const ai = new FakeAi(goodChoice);
    startWorker(ai, [s.streamId], { aiBalls: 'key' });
    const balls: Outcome[] = ['0', '4', '1', '6', 'W', '2'];
    for (const [i, o] of balls.entries()) {
      await bowl(s.streamId, o);
      await waitRows(s.streamId, i + 1);
    }
    const r = await rows(s.streamId);
    expect(r.map((x) => x.source)).toEqual(['fallback', 'ai', 'fallback', 'ai', 'ai', 'fallback']);
    expect(ai.requests.flat().map((b) => b.seq)).toEqual([2, 4, 5]);
  });

  it('a hanging AI: ready-made line within the deadline, one request at a time, balls unaffected', async () => {
    const s = await newStream();
    const ai = new FakeAi(() => 'hang');
    startWorker(ai, [s.streamId], { deadlineMs: 3_000 });
    const commitMs: number[] = [];
    for (let i = 0; i < 12; i++) {
      const t = Date.now();
      await bowl(s.streamId);
      commitMs.push(Date.now() - t);
      await new Promise((r) => setTimeout(r, 250));
    }
    const r = await waitRows(s.streamId, 12);
    expect(r.every((x) => x.source === 'fallback')).toBe(true);
    expect(Math.max(...r.map((x) => x.delay_ms))).toBeLessThan(3_000);
    expect(ai.requests.length).toBeGreaterThan(0);
    expect(ai.maxInFlight).toBe(1);
    // A ball that waited for the AI would take seconds.
    expect(Math.max(...commitMs)).toBeLessThan(500);
  });

  it('a slow but working AI answers several balls at once', async () => {
    const s = await newStream();
    const ai = new FakeAi(() => ({ afterMs: 600 }));
    startWorker(ai, [s.streamId]);
    for (let i = 0; i < 4; i++) await bowl(s.streamId);
    const r = await waitRows(s.streamId, 4);
    expect(r.every((x) => x.source === 'ai')).toBe(true);
    expect(ai.requests.length).toBeLessThanOrEqual(3);
    expect(Math.max(...ai.requests.map((b) => b.length))).toBeLessThanOrEqual(3);
  });

  it('a failing AI is paused and every ball gets a ready-made line', async () => {
    const s = await newStream();
    const ai = new FakeAi(() => 'fail');
    const { gateway } = startWorker(ai, [s.streamId]);
    for (let i = 0; i < 10; i++) {
      await bowl(s.streamId);
      await waitRows(s.streamId, i + 1);
    }
    expect((await rows(s.streamId)).every((x) => x.source === 'fallback')).toBe(true);
    expect(ai.requests).toHaveLength(5);
    expect(gateway.available('commentary')).toBe(false);
  });

  it.each<[string, (b: Ball) => Item[]]>([
    ['a made-up template', (b) => [{ seq: b.seq, templateId: 'four.hacked', clauseId: 'none' }]],
    [
      'a line for another kind of ball',
      (b) => [{ seq: b.seq, templateId: 'six.big', clauseId: 'none' }],
    ],
    [
      'a false extra sentence',
      (b) => [{ seq: b.seq, templateId: 'dot.bowler', clauseId: 'milestone.100' }],
    ],
    [
      'another ball number',
      (b) => [{ seq: b.seq + 1, templateId: 'dot.bowler', clauseId: 'none' }],
    ],
    ['an empty answer', () => []],
  ])('%s from the AI is replaced and labelled Auto', async (_name, lie) => {
    const s = await newStream();
    startWorker(new FakeAi((balls) => balls.flatMap(lie)), [s.streamId]);
    const d = await bowl(s.streamId, '0');
    const [row] = await waitRows(s.streamId, 1);
    expect(row?.source).toBe('fallback');
    expect(row?.text).toBe(selectByRule(await factsFor(d)).text);
  });

  it('two workers never write or send a line twice', async () => {
    const s = await newStream();
    const a = startWorker(new FakeAi(goodChoice), [s.streamId], { instanceId: 'a' });
    const b = startWorker(new FakeAi(goodChoice), [s.streamId], { instanceId: 'b' });
    for (let i = 0; i < 20; i++) await bowl(s.streamId);
    await waitRows(s.streamId, 20);
    await Promise.all([a.worker.stop(), b.worker.stop()]);
    const ids = [...a.sent, ...b.sent].map((x) => x.ballSeq).sort((x, y) => x - y);
    expect(ids).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('old balls from before the worker existed are filled in without any AI call or message', async () => {
    const s = await newStream();
    for (let i = 0; i < 30; i++) await bowl(s.streamId);
    await h.pool.query(
      `UPDATE outbox_events SET created_at = now() - interval '1 hour' WHERE payload->>'streamId' = $1`,
      [s.streamId],
    );
    const ai = new FakeAi(goodChoice);
    const { sent } = startWorker(ai, [s.streamId]);
    const r = await waitRows(s.streamId, 30);
    expect(r.every((x) => x.source === 'fallback')).toBe(true);
    expect(ai.requests).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('a job left by a crashed worker is picked up when its lease ends', async () => {
    const s = await newStream();
    await bowl(s.streamId);
    await h.pool.query(
      `UPDATE outbox_events SET status = 'leased', leased_by = 'dead', lease_token = gen_random_uuid(),
              lease_until = now() + interval '700 milliseconds' WHERE payload->>'streamId' = $1`,
      [s.streamId],
    );
    startWorker(new FakeAi(goodChoice), []);
    await new Promise((r) => setTimeout(r, 300));
    expect(await rows(s.streamId)).toEqual([]);
    await waitRows(s.streamId, 1);
  });

  it('stopping while the AI is thinking still saves the line', async () => {
    const s = await newStream();
    const ai = new FakeAi(() => 'hang');
    const { worker } = startWorker(ai, [s.streamId]);
    await bowl(s.streamId);
    while (ai.requests.length === 0) await new Promise((r) => setTimeout(r, 10));
    const t = Date.now();
    await worker.stop();
    expect(Date.now() - t).toBeLessThan(1_000);
    expect(await rows(s.streamId)).toMatchObject([{ source: 'fallback' }]);
  });
});

describe('over HTTP and WebSocket', () => {
  it('reaches connected fans, shows in the ball list, and diagnostics are for admins only', async () => {
    const w = await startWsApp(h);
    try {
      const s = await newStream();
      const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}`);
      expect(w.app.hub?.watchedStreams()).toEqual([s.streamId]);
      const worker = new CommentaryWorker({
        pool: h.pool,
        gateway: new AiGateway({
          provider: new FakeAi(goodChoice),
          dailyRequests: 100,
          requestsPerMinute: 100,
          dailyTokens: 1e6,
        }),
        instanceId: 'ws',
        log: { warn: () => undefined },
        watchedStreams: () => w.app.hub?.watchedStreams() ?? [],
        publish: (id, ev) => w.app.hub?.publishEvent(id, ev),
        deadlineMs: 8_000,
        maxBatch: 3,
        aiBalls: 'key',
        pollMs: 20,
      });
      worker.start();
      running.push(worker);
      await w.app.hub?.publishCommitted(await bowl(s.streamId, '4'));
      await c.waitFor((x) => x.frames.some((f) => f.type === 'commentary'));
      const frame = c.frames.find((f) => f.type === 'commentary');
      expect(frame).toMatchObject({ ballSeq: 1, source: 'ai' });
      const res = await w.app.inject(`/api/matches/${s.publicId}/balls`);
      const [ball] = BallsResponseSchema.parse(res.json()).balls;
      expect(ball?.commentary).toEqual({ text: frame?.text, source: 'ai' });
      await c.close();

      const url = '/api/admin/diagnostics';
      expect((await w.app.inject(url)).statusCode).toBe(401);
      const signup = await w.app.inject({
        method: 'POST',
        url: '/api/auth/signup',
        remoteAddress: randomIp(),
        payload: { email: uniqueEmail(), password: GOOD_PASSWORD, name: 'Fan' },
      });
      const { token, user } = AuthResponseSchema.parse(signup.json());
      const headers = { authorization: `Bearer ${token}` };
      expect((await w.app.inject({ url, headers })).statusCode).toBe(403);
      await h.pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [user.id]);
      const login = await w.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: randomIp(),
        payload: { email: user.email, password: GOOD_PASSWORD },
      });
      const admin = AuthResponseSchema.parse(login.json()).token;
      const d = await w.app.inject({ url, headers: { authorization: `Bearer ${admin}` } });
      expect(d.statusCode).toBe(200);
      expect(d.json()).toMatchObject({ ai: { model: null }, waitingJobs: 0 });
    } finally {
      await w.close();
    }
  });
});
