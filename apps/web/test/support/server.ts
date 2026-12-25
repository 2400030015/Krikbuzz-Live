/** A fake API and WebSocket server that behaves like the real ones for the web tests. */
import { vi } from 'vitest';
import type { BallDTO, MatchSnapshot } from '@krikbuzz/shared';

type Reply = { status: number; body: unknown } | 'network-error';
type Handler = (url: URL, body: unknown) => Reply;

export class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  readonly url: URL;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: URL | string) {
    this.url = new URL(url);
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  frame(...frames: object[]) {
    this.readyState = FakeSocket.OPEN;
    for (const f of frames) this.onmessage?.({ data: JSON.stringify(f) });
  }
  balls(...balls: (BallDTO | undefined)[]) {
    const at = '2026-12-25T10:00:00.000Z';
    this.frame(...balls.map((b) => ({ ...b, type: 'ball', committedAt: at, broadcastAt: at })));
  }
  /** What the server sends once the socket is up. */
  welcome(lastSeq: number, streamInstanceId = 'stream-1') {
    const hello = { type: 'hello', matchId: 'demo', lastSeq, streamInstanceId };
    this.frame({ ...hello, serverTime: 1, instance: 'api-1' });
  }
  ready(lastSeq: number) {
    this.frame({ type: 'replay_complete', lastSeq });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
}

export class FakeServer {
  calls: string[] = [];
  bodies: unknown[] = [];
  lastSeq = 0;
  routes = new Map<string, Handler>();

  constructor(
    readonly balls: BallDTO[],
    readonly snaps: MatchSnapshot[],
  ) {
    FakeSocket.all = [];
    this.routes.set('GET /api/matches/demo', () => ({ status: 200, body: snaps[this.lastSeq] }));
    this.routes.set('GET /api/matches/demo/balls', (url) => {
      const since = Number(url.searchParams.get('since'));
      const limit = Number(url.searchParams.get('limit'));
      const body = { balls: balls.slice(since, Math.min(this.lastSeq, since + limit)) };
      return { status: 200, body };
    });
    this.routes.set('GET /api/matches/demo/leaderboard', () => ({
      status: 200,
      body: { leaderboard: [], cycle: 1, leaderboardVersion: 0 },
    }));
    this.routes.set('GET /api/matches/demo/predictions/me', () => ({
      status: 200,
      body: { predictions: [], eligible: null },
    }));
  }

  install() {
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', (path: string, init: RequestInit = {}) => {
      const url = new URL(path, 'http://localhost');
      const method = init.method ?? 'GET';
      this.calls.push(`${method} ${url.pathname}${url.search}`);
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      if (body !== undefined) this.bodies.push(body);
      const reply = this.routes.get(`${method} ${url.pathname}`)?.(url, body) ?? 'network-error';
      if (reply === 'network-error') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(Response.json(reply.body, { status: reply.status }));
    });
  }
}

export const failure = (status: number, code: string, message: string): Reply => ({
  status,
  body: { error: { code, message } },
});

export const socket = (): FakeSocket => {
  const ws = FakeSocket.all.at(-1);
  if (ws === undefined) throw new Error('no socket was opened');
  return ws;
};
