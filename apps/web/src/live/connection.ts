import {
  BallsResponseSchema,
  MatchSnapshotSchema,
  ServerFrameSchema,
  type BallDTO,
  type MatchSnapshot,
  type NonBallEvent,
} from '@krikbuzz/shared';
import { api, messageOf } from '../lib/api';
import {
  applyBalls,
  applyCommentary,
  applyEligible,
  applySnapshot,
  firstWithoutCommentary,
  fromSnapshot,
  needsSnapshot,
  prependHistory,
  type MatchState,
} from './model';

export type ConnStatus = 'connecting' | 'live' | 'catching-up' | 'reconnecting' | 'offline';

export interface LiveView {
  match: MatchState | null;
  /** Set only when nothing could be loaded yet. */
  error: string | null;
  status: ConnStatus;
  attempt: number;
  /** Balls being replayed after a reconnect. */
  missed: number;
  updatedAt: number | null;
  notice: string | null;
  /** The match on screen is the copy kept on this device, not one read from the server. */
  saved: boolean;
}

export const initialView: LiveView = {
  match: null,
  error: null,
  status: 'connecting',
  attempt: 0,
  missed: 0,
  updatedAt: null,
  notice: null,
  saved: false,
};

const HISTORY = 60;
const GAP_PAGE = 500;
const PING_AFTER_MS = 7_000;
const DEAD_AFTER_MS = 14_000;
const CONNECT_TIMEOUT_MS = 6_000;
const STABLE_MS = 30_000;
const NOTICE_MS = 45_000;
/** How often lines that never arrived are looked up, and how many balls back. */
const COMMENTARY_REPAIR_MS = 10_000;
const COMMENTARY_REPAIR_BALLS = 12;

/** Plan §9.8 rule 7: exponential, capped at 15 s, with jitter so fans do not reconnect together. */
export const backoffMs = (attempt: number, random = Math.random()): number =>
  Math.min(15_000, 500 * 2 ** attempt) * (0.5 + random / 2);

interface Options {
  matchId: string;
  update: (change: Partial<LiveView>) => void;
  /** A non-ball event, after this class has applied its own part of it. */
  onEvent: (event: NonBallEvent) => void;
  /** The copy kept on this device, for when the server cannot be reached. */
  restore?: () => { at: number; match: MatchState } | null;
  /** The stream was interrupted: anything read over HTTP may be out of date. */
  onReconcile: () => void;
}

/**
 * One match's live connection (plan §9.8): snapshot first, then `/ws?since=<seq>&hello=1`,
 * reconnecting with the last applied seq until `stop()`.
 */
export class LiveConnection {
  private match: MatchState | null = null;
  private ws: WebSocket | null = null;
  private inbox: BallDTO[] = [];
  private attempt = 0;
  private everLive = false;
  private showingSaved = false;
  private stopped = false;
  private lastMessageAt = 0;
  private fillingGap = false;
  private snapshotWanted = false;
  private snapshotRunning = false;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private watchdog: ReturnType<typeof setInterval> | undefined;
  private repair: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly o: Options) {}

  start(): void {
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    document.addEventListener('visibilitychange', this.onVisible);
    this.watchdog = setInterval(this.checkAlive, 2_000);
    this.repair = setInterval(() => {
      if (this.ws !== null) void this.repairCommentary(COMMENTARY_REPAIR_BALLS);
    }, COMMENTARY_REPAIR_MS);
    void this.hydrate();
  }

  stop(): void {
    this.stopped = true;
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    document.removeEventListener('visibilitychange', this.onVisible);
    clearInterval(this.watchdog);
    clearInterval(this.repair);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.dropSocket();
  }

  /** The retry button. */
  retry(): void {
    this.attempt = 0;
    this.o.update({ error: null, status: 'connecting', attempt: 0 });
    this.resume();
  }

  /** Loads the page of balls before the oldest one in the feed. */
  async loadEarlier(): Promise<void> {
    const m = this.match;
    if (m === null) return;
    const first = m.feed[0]?.seq ?? m.feedSeq + 1;
    if (first <= 1) return;
    const since = Math.max(0, first - 1 - HISTORY);
    const page = await this.fetchBalls(since, first - 1 - since);
    if (this.match !== null) this.commit(prependHistory(this.match, page));
  }

  dismissNotice(): void {
    this.o.update({ notice: null });
  }

  // ---------------------------------------------------------------- loading

  private readonly path = (suffix = '') =>
    `/api/matches/${encodeURIComponent(this.o.matchId)}${suffix}`;

  private readonly fetchBalls = async (since: number, limit: number): Promise<BallDTO[]> =>
    (
      await api(
        this.path(`/balls?since=${String(since)}&limit=${String(limit)}`),
        BallsResponseSchema,
        { auth: false },
      )
    ).balls;

  private readonly fetchSnapshot = (): Promise<MatchSnapshot> =>
    api(this.path(), MatchSnapshotSchema, { auth: false });

  /** First load, or a full reload when the server's stream is not the one we knew. */
  private async hydrate(): Promise<void> {
    try {
      const snap = await this.fetchSnapshot();
      if (this.stopped) return;
      this.inbox = [];
      const refresh = this.showingSaved;
      this.showingSaved = false;
      this.commit(fromSnapshot(snap));
      this.o.update({ error: null, saved: false });
      if (refresh) this.o.onReconcile();
      this.connect();
      await this.loadEarlier().catch(() => undefined); // the feed offers a button for it
    } catch (err) {
      if (this.stopped) return;
      if (this.match === null) {
        const saved = this.o.restore?.() ?? null;
        if (saved === null) this.o.update({ error: messageOf(err) });
        else {
          this.showingSaved = true;
          this.commit(saved.match);
          this.o.update({ saved: true, updatedAt: saved.at });
        }
      }
      this.scheduleReconnect();
    }
  }

  /** Re-reads the board; calls made while one is running share the next run. */
  private refreshBoard(): void {
    this.snapshotWanted = true;
    if (this.snapshotRunning || this.stopped) return;
    this.snapshotRunning = true;
    this.snapshotWanted = false;
    this.fetchSnapshot()
      .then((snap) => {
        if (this.match === null || this.stopped) return;
        if (snap.streamInstanceId === this.match.board.streamInstanceId) {
          this.commit(applySnapshot(this.match, snap));
        }
      })
      .catch(() => {
        this.after('board', 1_500, () => {
          this.refreshBoard();
        });
      })
      .finally(() => {
        this.snapshotRunning = false;
        if (this.snapshotWanted) this.refreshBoard();
      });
  }

  // ---------------------------------------------------------------- socket

  private connect(): void {
    if (this.stopped || this.match === null) return;
    this.dropSocket();
    const url = new URL('/ws', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.search = new URLSearchParams({
      matchId: this.o.matchId,
      since: String(this.match.feedSeq),
      hello: '1',
    }).toString();
    const ws = new WebSocket(url);
    this.ws = ws;
    this.lastMessageAt = Date.now();
    ws.onmessage = (e: MessageEvent<unknown>) => {
      if (this.ws === ws) this.onMessage(e.data);
    };
    ws.onclose = () => {
      if (this.ws === ws) this.lost();
    };
  }

  private dropSocket(): void {
    const ws = this.ws;
    this.ws = null;
    this.clear('stable');
    ws?.close();
  }

  private onMessage(data: unknown): void {
    this.lastMessageAt = Date.now();
    let raw: unknown;
    try {
      raw = JSON.parse(String(data));
    } catch {
      return;
    }
    const parsed = ServerFrameSchema.safeParse(raw);
    if (!parsed.success || this.match === null) return; // an unknown frame from a newer server
    const f = parsed.data;
    switch (f.type) {
      case 'ball':
        this.inbox.push(f);
        // A replay can be thousands of frames: apply them in batches, not one render each.
        if (!this.timers.has('flush')) {
          this.after('flush', 30, () => {
            this.flush();
          });
        }
        return;
      case 'hello': {
        if (f.streamInstanceId !== this.match.board.streamInstanceId) {
          this.restart();
          return;
        }
        const missed = f.lastSeq - this.match.feedSeq;
        if (missed > 0) this.o.update({ status: 'catching-up', missed });
        return;
      }
      case 'notice':
        this.restart();
        return;
      case 'replay_complete':
        this.flush();
        this.o.update({ status: 'live', attempt: 0, missed: 0, updatedAt: Date.now() });
        this.after('stable', STABLE_MS, () => {
          this.attempt = 0;
        });
        if (this.everLive) {
          this.refreshBoard();
          void this.repairCommentary(GAP_PAGE);
          this.o.onReconcile();
        }
        this.everLive = true;
        return;
      case 'pong':
        return;
      default:
        this.onEvent(f);
    }
  }

  private onEvent(ev: NonBallEvent): void {
    if (this.match === null) return;
    if (ev.type === 'prediction_window') {
      this.commit(applyEligible(this.match, ev.eligible, ev.windowVersion));
    } else if (ev.type === 'commentary') {
      const { text, source } = ev;
      this.commit(applyCommentary(this.match, ev.ballSeq, { text, source }));
    } else if (ev.type === 'match_status') {
      this.refreshBoard();
      if (ev.status === 'innings_complete') this.showNotice('Innings break');
      else if (ev.status === 'completed' && typeof ev.result === 'string') {
        this.showNotice(ev.result);
      }
    }
    this.o.onEvent(ev);
  }

  /** Lines are sent once, so any we missed are read with their balls (§9.9). */
  private async repairCommentary(window: number): Promise<void> {
    if (this.match === null) return;
    const first = firstWithoutCommentary(this.match, window);
    if (first === null) return;
    const balls = await this.fetchBalls(first - 1, window).catch(() => []);
    for (const b of balls) {
      if (b.commentary !== null) this.commit(applyCommentary(this.match, b.seq, b.commentary));
    }
  }

  private showNotice(notice: string): void {
    this.o.update({ notice });
    this.after('notice', NOTICE_MS, () => {
      this.o.update({ notice: null });
    });
  }

  private flush(): void {
    this.clear('flush');
    if (this.match === null) return;
    const { state, applied, held } = applyBalls(this.match, this.inbox);
    this.inbox = held;
    if (applied.length > 0) {
      this.commit(state);
      this.o.update({ updatedAt: Date.now() });
      const changed = applied.at(-1)?.seq !== state.board.asOfSeq;
      if (changed || applied.some(needsSnapshot)) this.refreshBoard();
    }
    if (held.length > 0) void this.fillGap();
  }

  /** Fetches the balls between the feed and the ones waiting in the inbox. */
  private async fillGap(): Promise<void> {
    if (this.fillingGap) return;
    this.fillingGap = true;
    try {
      const m = this.match;
      if (m === null) return;
      const page = await this.fetchBalls(m.feedSeq, GAP_PAGE);
      if (page.length === 0) throw new Error('the missing balls are not available');
      this.inbox.push(...page);
    } catch {
      this.lost(); // reconnecting replays everything after feedSeq
      return;
    } finally {
      this.fillingGap = false;
    }
    if (!this.stopped) this.flush();
  }

  // ---------------------------------------------------------------- recovery

  private restart(): void {
    this.dropSocket();
    void this.hydrate().then(() => {
      this.o.onReconcile();
    });
  }

  private lost(): void {
    this.flushQuietly();
    this.dropSocket();
    this.scheduleReconnect();
  }

  /** Keeps balls that arrived just before the connection dropped. */
  private flushQuietly(): void {
    if (this.match === null) return;
    const { state, applied } = applyBalls(this.match, this.inbox);
    this.inbox = [];
    if (applied.length > 0) this.commit(state);
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (!navigator.onLine) {
      this.clear('reconnect');
      this.o.update({ status: 'offline' });
      return;
    }
    const delay = backoffMs(this.attempt);
    this.attempt++;
    this.o.update({ status: 'reconnecting', attempt: this.attempt });
    this.after('reconnect', delay, () => {
      this.resume();
    });
  }

  private resume(): void {
    this.clear('reconnect');
    if (this.match === null || this.showingSaved) void this.hydrate();
    else this.connect();
  }

  private readonly onOnline = () => {
    this.attempt = 0;
    this.o.update({ status: 'reconnecting', attempt: 1 });
    this.resume();
  };

  private readonly onOffline = () => {
    this.flushQuietly();
    this.dropSocket();
    this.scheduleReconnect();
  };

  private readonly onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    if (this.ws === null) {
      if (navigator.onLine && this.timers.has('reconnect')) this.resume();
    } else this.checkAlive();
  };

  /** Phones often drop a connection without telling the page, so silence is tested with a ping. */
  private readonly checkAlive = () => {
    if (this.ws === null) return;
    const quiet = Date.now() - this.lastMessageAt;
    const limit = this.ws.readyState === WebSocket.CONNECTING ? CONNECT_TIMEOUT_MS : DEAD_AFTER_MS;
    if (quiet > limit) this.lost();
    else if (quiet > PING_AFTER_MS && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send('{"type":"ping"}');
    }
  };

  // ---------------------------------------------------------------- helpers

  private commit(match: MatchState): void {
    this.match = match;
    this.o.update({ match });
  }

  private after(name: string, ms: number, fn: () => void): void {
    this.clear(name);
    this.timers.set(
      name,
      setTimeout(() => {
        this.timers.delete(name);
        if (!this.stopped) fn();
      }, ms),
    );
  }

  private clear(name: string): void {
    clearTimeout(this.timers.get(name));
    this.timers.delete(name);
  }
}
