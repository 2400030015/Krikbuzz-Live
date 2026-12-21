/**
 * Shared helpers for the realtime load and chaos harnesses (plan §16.4). Standalone: talks
 * to a deployed or local API over HTTP and WebSocket only.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import WebSocket from 'ws';

export interface Args {
  base: string;
  match: string;
  clients: number;
  balls: number;
  report: string | null;
  timeoutMs: number;
}

export function parseArgs(argv: string[], defaults: Partial<Args> = {}): Args {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : process.env[name.toUpperCase().replace(/-/g, '_')];
  };
  const base = (get('base') ?? defaults.base ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
  return {
    base,
    match: get('match') ?? defaults.match ?? 'demo',
    clients: Number(get('clients') ?? defaults.clients ?? 50),
    balls: Number(get('balls') ?? defaults.balls ?? 100),
    report: get('report') ?? defaults.report ?? null,
    timeoutMs: Number(get('timeout-ms') ?? defaults.timeoutMs ?? 15 * 60_000),
  };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → HTTP ${String(res.status)}`);
  return (await res.json()) as T;
}

/** Server clock − local clock, from the lowest-RTT of 5 samples of /api/time (plan §16.4). */
export async function clockOffset(base: string): Promise<{ offsetMs: number; rttMs: number }> {
  let best = { offsetMs: 0, rttMs: Number.POSITIVE_INFINITY };
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    const { serverTime } = await getJson<{ serverTime: number }>(`${base}/api/time`);
    const t1 = Date.now();
    if (t1 - t0 < best.rttMs) best = { offsetMs: serverTime - (t0 + t1) / 2, rttMs: t1 - t0 };
  }
  return best;
}

export async function lastSeq(base: string, match: string): Promise<number> {
  const { matches } = await getJson<{ matches: { id: string; lastSeq: number }[] }>(
    `${base}/api/matches`,
  );
  const m = matches.find((x) => x.id === match);
  if (m === undefined) throw new Error(`match ${match} not listed by ${base}/api/matches`);
  return m.lastSeq;
}

/** The authoritative set from PostgreSQL via REST: never derived from what clients saw. */
export async function authoritativeSeqs(
  base: string,
  match: string,
  since: number,
  upTo: number,
): Promise<number[]> {
  const { balls } = await getJson<{ balls: { seq: number }[] }>(
    `${base}/api/matches/${match}/balls?since=${String(since)}`,
  );
  return balls.map((b) => b.seq).filter((s) => s <= upTo);
}

export async function waitForSeq(
  base: string,
  match: string,
  target: number,
  timeoutMs: number,
): Promise<void> {
  const until = Date.now() + timeoutMs;
  while ((await lastSeq(base, match)) < target) {
    if (Date.now() > until) throw new Error(`timed out waiting for seq ${String(target)}`);
    await sleep(500);
  }
}

export function wsUrl(base: string, match: string, since: number): string {
  return `${base.replace(/^http/, 'ws')}/ws?matchId=${encodeURIComponent(match)}&since=${String(since)}`;
}

export interface BallMsg {
  type: string;
  seq?: number;
  committedAt?: string;
  broadcastAt?: string;
}

export function openSocket(
  url: string,
  onBall: (m: BallMsg, receivedAt: number) => void,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false });
    ws.on('message', (data) => {
      const receivedAt = Date.now();
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(new Uint8Array(data)).toString('utf8');
      const m = JSON.parse(text) as BallMsg;
      if (m.type === 'ball' && typeof m.seq === 'number') onBall(m, receivedAt);
    });
    ws.once('open', () => {
      resolve(ws);
    });
    ws.once('unexpected-response', (_req, res) => {
      reject(new Error(`upgrade rejected: HTTP ${String(res.statusCode)}`));
    });
    ws.once('error', reject);
  });
}

export function percentiles(values: number[]): {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
} {
  const v = [...values].sort((a, b) => a - b);
  const at = (q: number) =>
    v.length === 0 ? 0 : (v[Math.min(v.length - 1, Math.ceil(q * v.length) - 1)] ?? 0);
  return { count: v.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: v.at(-1) ?? 0 };
}

export function writeReport(path: string | null, report: unknown): void {
  const json = JSON.stringify(report, null, 2);
  if (path !== null) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${json}\n`);
  }
  console.log(json);
}
