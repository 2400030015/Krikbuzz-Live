import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveConnection, backoffMs, initialView, type LiveView } from '../src/live/connection';
import { loadSaved, save } from '../src/live/saved';
import { FakeServer, FakeSocket, socket } from './support/server';
import { innings } from './support/sim';

const { balls, snaps } = innings(7);
let server: FakeServer;
let view: LiveView;
let conn: LiveConnection;
const onEvent = vi.fn();
const onReconcile = vi.fn();
const feed = () => view.match?.feed.map((b) => b.seq) ?? [];
const upTo = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const settle = (ms = 50) => vi.advanceTimersByTimeAsync(ms);
const setOnline = (value: boolean) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
  window.dispatchEvent(new Event(value ? 'online' : 'offline'));
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(1);
  onEvent.mockClear();
  onReconcile.mockClear();
  server = new FakeServer(balls, snaps);
  server.lastSeq = 80;
  server.install();
  view = initialView;
  conn = new LiveConnection({
    matchId: 'demo',
    update: (c) => {
      view = { ...view, ...c };
    },
    onEvent,
    onReconcile,
  });
  conn.start();
  await settle();
});
afterEach(() => {
  conn.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('LiveConnection (§9.8)', () => {
  it('loads the snapshot, then connects from exactly that ball and fills in the feed', () => {
    expect(server.calls[0]).toBe('GET /api/matches/demo');
    expect(FakeSocket.all).toHaveLength(1);
    expect(socket().url.search).toBe('?matchId=demo&since=80&hello=1');
    expect(feed()).toEqual(upTo(21, 80));
    socket().welcome(80);
    socket().ready(80);
    expect(view.status).toBe('live');
  });

  it('shows each ball once however often it arrives, and repairs a gap over HTTP', async () => {
    socket().ready(80);
    server.lastSeq = 86;
    socket().balls(balls[80], balls[80], balls[79], balls[85]); // 81, 81, 80, then 86
    await settle();
    expect(server.calls).toContain('GET /api/matches/demo/balls?since=81&limit=500');
    expect(feed()).toEqual(upTo(21, 86));
    expect(view.match?.board.score).toEqual(snaps[86]?.score);
    expect(view.match?.board.batters).toEqual(snaps[86]?.batters);
  });

  it('without a server it shows the saved match, says so, and reloads when the server is back', async () => {
    conn.stop();
    const snapshot = server.routes.get('GET /api/matches/demo');
    server.routes.delete('GET /api/matches/demo');
    FakeSocket.all = [];
    onReconcile.mockClear();
    save(1_000, view.match ?? expect.fail('no match'), null);
    view = initialView;
    conn = new LiveConnection({
      matchId: 'demo',
      update: (c) => {
        view = { ...view, ...c };
      },
      onEvent,
      onReconcile,
      restore: loadSaved,
    });
    conn.start();
    await settle();
    expect(view).toMatchObject({ saved: true, updatedAt: 1_000, error: null });
    expect(view.match?.board).toEqual(snaps[80]);
    expect(feed()).toEqual(upTo(45, 80));
    expect(FakeSocket.all).toEqual([]); // hours of old balls are never replayed
    if (snapshot !== undefined) server.routes.set('GET /api/matches/demo', snapshot);
    server.lastSeq = 90;
    await settle(1_000);
    expect(view.saved).toBe(false);
    expect(view.match?.board.asOfSeq).toBe(90);
    expect(socket().url.search).toBe('?matchId=demo&since=90&hello=1');
    expect(onReconcile).toHaveBeenCalledOnce();
  });

  it('ignores a saved match it cannot read', () => {
    localStorage.setItem('krikbuzz.saved.demo', '{"at":1,"board":{"id":5}}');
    expect(loadSaved()).toBeNull();
    localStorage.removeItem('krikbuzz.saved.demo');
    expect(loadSaved()).toBeNull();
  });

  it('reconnects with the last ball it has, waiting longer each time', async () => {
    socket().ready(80);
    server.lastSeq = 90;
    socket().balls(balls[80]);
    socket().drop(); // before the batch was applied: ball 81 must not be lost
    expect(view.status).toBe('reconnecting');
    await settle(499);
    expect(FakeSocket.all).toHaveLength(1);
    await settle(1);
    expect(socket().url.searchParams.get('since')).toBe('81');
    socket().drop();
    await settle(999);
    expect(FakeSocket.all).toHaveLength(2);
    await settle(1);
    expect(view.attempt).toBe(2);
    expect(onReconcile).not.toHaveBeenCalled();
    socket().welcome(90);
    expect(view).toMatchObject({ status: 'catching-up', missed: 9 });
    socket().balls(...balls.slice(81, 90));
    socket().ready(90);
    await settle();
    expect(view).toMatchObject({ status: 'live', attempt: 0 });
    expect(feed()).toEqual(upTo(21, 90));
    expect(onReconcile).toHaveBeenCalledOnce();
  });

  it('starts again when the server has a different stream or never had our balls', async () => {
    server.lastSeq = 12;
    socket().frame({ type: 'notice', code: 'SINCE_AHEAD', lastSeq: 12 });
    await settle();
    expect(view.match?.board.asOfSeq).toBe(12);
    expect(feed()).toEqual(upTo(1, 12));
    expect(socket().url.searchParams.get('since')).toBe('12');
    socket().welcome(12, 'another-stream');
    await settle();
    expect(FakeSocket.all).toHaveLength(3);
  });

  it('waits while offline and reconnects at once when the phone is back', async () => {
    socket().ready(80);
    setOnline(false);
    expect(view.status).toBe('offline');
    await settle(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    setOnline(true);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('notices a connection that died silently, and one that never opens', async () => {
    socket().ready(80);
    await settle(9_000);
    expect(socket().sent).toContain('{"type":"ping"}');
    socket().frame({ type: 'pong' });
    await settle(10_000);
    expect(view.status).toBe('live');
    await settle(7_000);
    expect(FakeSocket.all).toHaveLength(2);
    await settle(9_500); // the second socket stays "connecting"
    expect(FakeSocket.all.length).toBeGreaterThan(2);
  });

  it('keeps trying after the first load fails, and shows why', async () => {
    conn.stop();
    server.routes.delete('GET /api/matches/demo');
    view = initialView;
    conn = new LiveConnection({
      matchId: 'demo',
      update: (c) => {
        view = { ...view, ...c };
      },
      onEvent,
      onReconcile,
    });
    conn.start();
    await settle();
    expect(view.match).toBeNull();
    expect(view.error).toMatch(/could not reach the server/i);
    server.routes.set('GET /api/matches/demo', () => ({ status: 200, body: snaps[80] }));
    await settle(600);
    expect(view.match?.board.asOfSeq).toBe(80);
    expect(view.error).toBeNull();
  });

  it('adds commentary to its ball and later finds a line it never received', async () => {
    const line = { text: 'A dot ball.', source: 'fallback' as const };
    for (const b of view.match?.feed ?? []) b.commentary = line;
    socket().ready(80);
    server.lastSeq = 82;
    socket().balls(balls[80], balls[81]);
    socket().frame({ type: 'commentary', id: 'c:81', matchId: 'demo', ballSeq: 81, ...line });
    await settle();
    expect(view.match?.feed.slice(-2).map((b) => b.commentary)).toEqual([line, null]);
    server.routes.set('GET /api/matches/demo/balls', (url) => {
      expect(url.search).toBe('?since=81&limit=12');
      return { status: 200, body: { balls: [{ ...balls[81], commentary: line }] } };
    });
    socket().frame({ type: 'pong' });
    await settle(10_000);
    expect(view.match?.feed.at(-1)?.commentary).toEqual(line);
  });

  it('ignores frames it does not understand', async () => {
    socket().ready(80);
    socket().frame({ type: 'from-the-future' });
    socket().onmessage?.({ data: 'not json' });
    await settle();
    expect(view.status).toBe('live');
  });

  it('backs off up to 15 seconds with jitter', () => {
    expect(backoffMs(0, 0)).toBe(250);
    expect(backoffMs(0, 1)).toBe(500);
    expect(backoffMs(3, 1)).toBe(4_000);
    expect(backoffMs(50, 1)).toBe(15_000);
  });
});
