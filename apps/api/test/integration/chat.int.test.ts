/* Tests a word filter, so it contains a few offensive words on purpose. */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AuthResponseSchema,
  ChatListSchema,
  ChatResponseSchema,
  type ChatMessage,
} from '@krikbuzz/shared';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import type { LlmProvider } from '../../src/modules/ai/provider.js';
import { commitDelivery, ensureCycle } from '../../src/modules/sim/commit.js';
import { buildTestApp, GOOD_PASSWORD, randomIp, uniqueEmail } from '../helpers/app.js';
import { openTestDb } from '../helpers/db.js';
import { createStream } from '../helpers/sim.js';
import { connect, startWsApp, type WsApp } from '../helpers/ws.js';

let h: DbHandle;
let w: WsApp;
let second: FastifyInstance;
beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
  w = await startWsApp(h);
  second = await buildTestApp(h);
});
afterAll(async () => {
  await second.close();
  await w.close();
  await h.close();
});

async function newMatch() {
  const s = await createStream(h.pool);
  await ensureCycle(h.pool, s.streamId);
  return s;
}
async function fan(name = 'Riya') {
  const r = await w.app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    remoteAddress: randomIp(),
    payload: { email: uniqueEmail(), password: GOOD_PASSWORD, name },
  });
  const { token, user } = AuthResponseSchema.parse(r.json());
  return { id: user.id, headers: { authorization: `Bearer ${token}` } };
}
type Fan = Awaited<ReturnType<typeof fan>>;
const send = (id: string, f: Fan | null, text: unknown, key?: string, on = w.app) =>
  on.inject({
    method: 'POST',
    url: `/api/matches/${id}/chat`,
    headers: { ...f?.headers, ...(key === undefined ? {} : { 'idempotency-key': key }) },
    payload: { text },
  });
const list = async (id: string, query = '') => {
  const r = await w.app.inject(`/api/matches/${id}/chat${query}`);
  expect(r.statusCode).toBe(200);
  return ChatListSchema.parse(r.json());
};
const seqs = (l: { messages: ChatMessage[] }) => l.messages.map((m) => m.chatSeq);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('fan chat', () => {
  it('saves, answers, and shows each message once to everyone; the sixth in 10 s is refused', async () => {
    const s = await newMatch();
    const f = await fan();
    const listeners = await Promise.all(
      [1, 2].map(() => connect(`${w.wsBase}/ws?matchId=${s.publicId}`)),
    );
    const sent: ChatMessage[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await send(s.publicId, f, 'great six mehta');
      expect(r.statusCode).toBe(200);
      sent.push(ChatResponseSchema.parse(r.json()).message);
    }
    const sixth = await send(s.publicId, f, 'great six mehta');
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(Number(sixth.headers['retry-after'])).toBeLessThanOrEqual(10);

    expect(sent.map((m) => m.chatSeq)).toEqual([1, 2, 3, 4, 5]);
    expect(sent[0]).toMatchObject({ matchId: s.publicId, user: { id: f.id, name: 'Riya' } });
    for (const c of listeners) {
      await c.waitFor((x) => x.frames.filter((fr) => fr.type === 'chat').length >= 5);
      await pause(50);
      const frames = c.frames.filter((fr) => fr.type === 'chat');
      expect(frames).toEqual(sent.map((m) => ({ ...m, type: 'chat', id: `m:${m.id}` })));
      await c.close();
    }
    expect((await list(s.publicId)).messages).toEqual(sent);
    // Another fan is not affected.
    expect((await send(s.publicId, await fan(), 'hello')).statusCode).toBe(200);
  });

  it('counts one limit for all servers, even for 30 requests at once', async () => {
    const s = await newMatch();
    const f = await fan();
    const codes = (
      await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          send(s.publicId, f, `run ${String(i)}`, undefined, i % 2 === 0 ? w.app : second),
        ),
      )
    ).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 200)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(25);
    expect(seqs(await list(s.publicId))).toEqual([1, 2, 3, 4, 5]);
  });

  it('abuse gets 422, is kept for review, and is never shown', async () => {
    const s = await newMatch();
    const f = await fan();
    const c = await connect(`${w.wsBase}/ws?matchId=${s.publicId}`);
    for (const text of ['f.u.c.k you', 'chutiya umpire', 'मादरचोद']) {
      const r = await send(s.publicId, f, text);
      expect(r.statusCode).toBe(422);
      expect(r.json()).toMatchObject({
        error: { code: 'MESSAGE_BLOCKED', details: { category: 'abuse' } },
      });
      expect(r.body).not.toContain(text);
    }
    expect((await send(s.publicId, f, 'sorry all')).statusCode).toBe(200);
    await c.waitFor((x) => x.frames.some((fr) => fr.type === 'chat'));
    expect(c.frames.filter((fr) => fr.type === 'chat').map((x) => x.text)).toEqual(['sorry all']);
    await c.close();
    expect(seqs(await list(s.publicId))).toEqual([1]);
    const { rows } = await h.pool.query<{ status: string; source: string }>(
      `SELECT c.status, r.source FROM chat_messages c JOIN moderation_results r ON r.message_id = c.id
        WHERE c.stream_id = $1 ORDER BY c.id`,
      [s.streamId],
    );
    expect(rows.map((r) => `${r.status} ${r.source}`)).toEqual([
      ...Array<string>(3).fill('blocked lexicon'),
      'published fallback',
    ]);
  });

  it('the same Idempotency-Key posts once and gives the same answer', async () => {
    const s = await newMatch();
    const f = await fan();
    const key = randomUUID();
    const [a, b] = await Promise.all([
      send(s.publicId, f, 'once only', key),
      send(s.publicId, f, 'once only', key),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(b.json()).toEqual(a.json());
    for (let i = 0; i < 8; i++) {
      expect((await send(s.publicId, f, 'once only', key)).json()).toEqual(a.json());
    }
    expect(seqs(await list(s.publicId))).toEqual([1]);
    const bad = randomUUID();
    expect((await send(s.publicId, f, 'fuck', bad)).statusCode).toBe(422);
    expect((await send(s.publicId, f, 'fuck', bad)).statusCode).toBe(422);
    expect((await send(s.publicId, f, 'hi', 'not-a-uuid')).statusCode).toBe(400);
  });

  it('needs an account, a valid text and a real match', async () => {
    const s = await newMatch();
    const f = await fan();
    expect((await send(s.publicId, null, 'hi')).statusCode).toBe(401);
    for (const t of ['', '   ', 'x'.repeat(281), 5, undefined]) {
      expect((await send(s.publicId, f, t)).statusCode).toBe(400);
    }
    expect((await send('nope', f, 'hi')).statusCode).toBe(404);
    expect((await w.app.inject('/api/matches/nope/chat')).statusCode).toBe(404);
    for (const q of ['?afterSeq=x', '?limit=0', '?limit=201', '?afterSeq=1&beforeSeq=2']) {
      expect((await w.app.inject(`/api/matches/${s.publicId}/chat${q}`)).statusCode).toBe(400);
    }
    const html = '<img src=x onerror=alert(1)> & "quotes"';
    expect((await send(s.publicId, f, html)).json()).toMatchObject({ message: { text: html } });
  });

  it('reads pages in both directions without gaps, and keeps matches apart', async () => {
    const s = await newMatch();
    const other = await newMatch();
    const fans = await Promise.all([fan(), fan(), fan()]);
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        send(s.publicId, fans[i % 3] ?? null, `ball ${String(i)}`),
      ),
    );
    expect(seqs(await list(s.publicId))).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const newest = await list(s.publicId, '?limit=5');
    expect([seqs(newest), newest.hasMore]).toEqual([[8, 9, 10, 11, 12], true]);
    const before = await list(s.publicId, '?beforeSeq=4&limit=5');
    expect([seqs(before), before.hasMore]).toEqual([[1, 2, 3], false]);
    const after = await list(s.publicId, '?afterSeq=2&limit=4');
    expect([seqs(after), after.hasMore]).toEqual([[3, 4, 5, 6], true]);
    expect((await list(other.publicId)).messages).toEqual([]);
  });

  it('a hanging AI delays only the sender a little; balls and clean chat carry on', async () => {
    let calls = 0;
    const llm: LlmProvider = {
      model: 'slow',
      generateJson: async (req) => {
        calls++;
        await pause(req.deadlineMs);
        return { ok: false, reason: 'timeout' };
      },
    };
    const on = await buildTestApp(h, { llm });
    try {
      const s = await newMatch();
      const started = Date.now();
      const waiting = send(s.publicId, await fan(), 'come on chargers', undefined, on);
      await pause(200);
      const t = Date.now();
      await commitDelivery(h.pool, s.streamId, { source: 'admin' });
      expect(Date.now() - t).toBeLessThan(500);
      expect((await waiting).statusCode).toBe(200);
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(calls).toBe(1);
    } finally {
      await on.close();
    }
  });

  it('the AI blocks abuse that has no listed word', async () => {
    const llm: LlmProvider = {
      model: 'judge',
      generateJson: (req) =>
        Promise.resolve({
          ok: true,
          data: req.schema.parse({ decision: 'block', category: 'hate', confidence: 0.9 }),
          model: 'judge',
          latencyMs: 9,
          tokens: 30,
        }),
    };
    const on = await buildTestApp(h, { llm });
    try {
      const s = await newMatch();
      const r = await send(s.publicId, await fan(), 'people like them should leave', undefined, on);
      expect(r.statusCode).toBe(422);
      expect(r.json()).toMatchObject({ error: { details: { category: 'hate' } } });
      expect((await list(s.publicId)).messages).toEqual([]);
    } finally {
      await on.close();
    }
  });
});
