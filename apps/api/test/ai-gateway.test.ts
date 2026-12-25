import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiGateway } from '../src/modules/ai/gateway.js';
import {
  geminiProvider,
  nullProvider,
  type LlmProvider,
  type LlmResult,
} from '../src/modules/ai/provider.js';

const schema = z.object({ answer: z.string() });
const request = (deadlineMs = 1_000) => ({
  system: 'sys',
  user: 'hello',
  schema,
  maxOutputTokens: 50,
  temperature: 0,
  deadlineMs,
});
const KEY = 'test-key-not-real';

let server: Server | null = null;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

interface Seen {
  url?: string;
  key?: string | string[];
  body?: { generationConfig: Record<string, unknown> };
}
/** A local stand-in for Google that answers with the given status and body. */
async function google(status: number, body: string | null, seen: Seen = {}): Promise<LlmProvider> {
  server = createServer((req, res) => {
    let data = '';
    req.on('data', (c: Buffer) => (data += c.toString()));
    req.on('end', () => {
      seen.url = req.url ?? '';
      seen.key = req.headers['x-goog-api-key'] ?? '';
      seen.body = JSON.parse(data) as NonNullable<Seen['body']>;
      if (body !== null) res.writeHead(status).end(body); // null: never answers
    });
  });
  await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return geminiProvider({
    apiKey: KEY,
    model: 'gemini-test',
    baseUrl: `http://127.0.0.1:${String(port)}`,
  });
}
const reply = (text: string) =>
  JSON.stringify({
    candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
    usageMetadata: { totalTokenCount: 42 },
  });

describe('Gemini provider', () => {
  it('sends the schema, keeps the key out of the URL, and returns checked data', async () => {
    const seen: Seen = {};
    const p = await google(200, reply('{"answer":"yes"}'), seen);
    expect(await p.generateJson(request())).toMatchObject({
      ok: true,
      data: { answer: 'yes' },
      model: 'gemini-test',
      tokens: 42,
    });
    expect(seen.url).toBe('/gemini-test:generateContent');
    expect(seen.key).toBe(KEY);
    expect(seen.body?.generationConfig).toMatchObject({
      responseMimeType: 'application/json',
      responseJsonSchema: { type: 'object', required: ['answer'] },
    });
  });

  it.each([
    ['rate limit', 429, '{}', 'rate_limited'],
    ['server error', 503, 'oops', 'unavailable'],
    ['bad key', 400, '{}', 'unavailable'],
    ['not JSON', 200, 'hello', 'invalid_output'],
    ['text that is not JSON', 200, reply('Sure! Here you go'), 'invalid_output'],
    ['wrong shape', 200, reply('{"answer":5}'), 'invalid_output'],
    ['blocked, no candidates', 200, '{}', 'invalid_output'],
  ])('%s is a result, not an exception', async (_name, status, body, reason) => {
    const p = await google(status, body);
    const r = await p.generateJson(request());
    expect(r).toMatchObject({ ok: false, reason });
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it('gives up at the deadline, and when nothing is listening', async () => {
    const started = Date.now();
    const p = await google(200, null);
    expect(await p.generateJson(request(150))).toMatchObject({ ok: false, reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(1_000);
    server?.closeAllConnections();
    await new Promise((r) => server?.close(r));
    expect(await p.generateJson(request())).toMatchObject({ ok: false, reason: 'unavailable' });
  });
});

describe('AiGateway', () => {
  const ok: LlmResult<never> = {
    ok: true,
    data: { answer: 'a' } as never,
    model: 'm',
    latencyMs: 100,
    tokens: 10,
  };
  const make = (
    answer: () => LlmResult<never>,
    limits: { dailyRequests: number; dailyTokens: number; requestsPerMinute?: number } = {
      dailyRequests: 100,
      dailyTokens: 1e6,
    },
  ) => {
    const state = { now: Date.UTC(2026, 11, 25, 12), calls: 0 };
    const provider: LlmProvider = {
      model: 'm',
      generateJson: () => {
        state.calls++;
        return Promise.resolve(answer());
      },
    };
    return {
      state,
      gw: new AiGateway({ requestsPerMinute: 1_000, provider, ...limits, now: () => state.now }),
    };
  };

  it('pauses after 5 failures, tries once after 30 s, and recovers', async () => {
    let broken = true;
    const { state, gw } = make(() => (broken ? { ok: false, reason: 'unavailable' } : ok));
    for (let i = 0; i < 8; i++) await gw.run('commentary', request());
    expect(state.calls).toBe(5);
    expect(gw.available('commentary')).toBe(false);
    state.now += 30_001;
    await Promise.all([gw.run('ask', request()), gw.run('ask', request())]);
    expect(state.calls).toBe(6);
    broken = false;
    state.now += 30_001;
    expect(await gw.run('ask', request())).toMatchObject({ ok: true });
    expect(gw.available('commentary')).toBe(true);
  });

  it('commentary can only use half of the day, the rest is left for chat and Ask', async () => {
    const { state, gw } = make(() => ok, { dailyRequests: 10, dailyTokens: 1e6 });
    for (let i = 0; i < 9; i++) await gw.run('commentary', request());
    expect(state.calls).toBe(5);
    expect(await gw.run('commentary', request())).toMatchObject({ reason: 'budget' });
    for (let i = 0; i < 9; i++) await gw.run('moderation', request());
    expect(state.calls).toBe(10);
    state.now += 24 * 3_600_000;
    expect(gw.available('commentary')).toBe(true);
  });

  it('commentary can only use half of a minute, so a fan always finds room', async () => {
    const limits = { dailyRequests: 1_000, dailyTokens: 1e6, requestsPerMinute: 10 };
    const { state, gw } = make(() => ok, limits);
    for (let i = 0; i < 9; i++) await gw.run('commentary', request());
    expect(state.calls).toBe(5);
    expect(gw.available('commentary')).toBe(false);
    for (let i = 0; i < 9; i++) await gw.run('ask', request());
    expect(state.calls).toBe(10);
    expect(await gw.run('moderation', request())).toMatchObject({ reason: 'budget' });
    state.now += 60_001;
    expect(gw.available('commentary')).toBe(true);
    expect(await gw.run('ask', request())).toMatchObject({ ok: true });
  });

  it('"too many requests" rests commentary only, never Ask and chat', async () => {
    let limited = true;
    const { state, gw } = make(() => (limited ? { ok: false, reason: 'rate_limited' } : ok));
    for (let i = 0; i < 8; i++) await gw.run('ask', request());
    expect(state.calls).toBe(8);
    expect(gw.available('commentary')).toBe(false);
    limited = false;
    expect(await gw.run('moderation', request())).toMatchObject({ ok: true });
    state.now += 30_001;
    expect(gw.available('commentary')).toBe(true);
  });

  it('counts tokens too, and survives a provider that throws', async () => {
    const { state, gw } = make(() => ok, { dailyRequests: 1_000, dailyTokens: 100 });
    for (let i = 0; i < 9; i++) await gw.run('commentary', request());
    expect(state.calls).toBe(5); // 50 of 100 tokens
    const thrower = make(() => {
      throw new Error('bug');
    });
    expect(await thrower.gw.run('ask', request())).toMatchObject({ ok: false });
  });

  it('a slow spell never makes it expect more than 4 s, so it keeps trying', async () => {
    const { gw } = make(() => ({ ...ok, latencyMs: 20_000 }));
    expect(gw.expectedLatencyMs('commentary')).toBe(1_500);
    await gw.run('commentary', request());
    expect(gw.expectedLatencyMs('commentary')).toBe(4_000);
  });

  it('is off without a key', async () => {
    const gw = new AiGateway({
      provider: nullProvider,
      dailyRequests: 1,
      dailyTokens: 1,
      requestsPerMinute: 1,
    });
    expect(gw.available('ask')).toBe(false);
    expect(await gw.run('ask', request())).toEqual({ ok: false, reason: 'no_key' });
  });
});
