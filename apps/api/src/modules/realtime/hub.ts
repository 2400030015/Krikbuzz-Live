import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import pg from 'pg';
import proxyaddr from 'proxy-addr';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  EVENT_TYPES,
  WS_CLOSE,
  errorEnvelope,
  type EventType,
  type NonBallEvent,
} from '@krikbuzz/shared';
import type { Metrics } from '../../lib/metrics.js';
import { BALL_NOTIFY_CHANNEL, type CommittedDelivery } from '../sim/commit.js';
import { predictionEvents } from '../predictions/events.js';
import type { Bus, BusMessage } from './bus.js';
import { Conn } from './conn.js';
import { ballFrame, eventFrame, fetchBalls, type Frame } from './frames.js';
import { Room } from './room.js';

const REPLAY_PAGE = 500;
/** Servers tell each other which streams they have viewers for; older news is ignored. */
const WATCHING_EVERY_MS = 4_000;
const WATCHING_VALID_MS = 10_000;
const MAX_SINCE = Number.MAX_SAFE_INTEGER;

interface Log {
  info(o: object, m?: string): void;
  warn(o: object, m?: string): void;
  error(o: object, m?: string): void;
}

/** Test hooks (plan §16.2 IT-14…IT-18); never set in production. */
export interface HubHooks {
  /** Runs after a connection is registered and before its replay query (IT-17). */
  afterRegister?: (conn: Conn) => Promise<void> | void;
  /** Boot-order hooks (IT-15): after LISTEN is up, and after last_seq has been read. */
  afterListen?: () => Promise<void>;
  afterRead?: () => Promise<void>;
  /** While true, publication paths (local, NOTIFY, reconciler) do not ingest (IT-18). */
  pausePublication?: boolean;
}

export interface HubOptions {
  pool: pg.Pool;
  connectionString: string;
  instanceId: string;
  allowedOrigins: readonly string[];
  trustProxy: boolean | string;
  maxConnectionsPerIp: number;
  metrics: Metrics;
  log: Log;
  heartbeatMs?: number;
  reconcileMs?: number;
  notifyGraceMs?: number;
  ringCapacity?: number;
  hooks?: HubHooks;
  /** The link to the other servers; none when there is only one. */
  bus?: Bus;
}

interface StreamRow {
  id: string;
  public_id: string;
  last_seq: number;
  stream_instance_id: string;
}

/**
 * The per-instance WebSocket hub (plan §9). Publication paths, all after commit:
 * in-process ingest on the committing instance, PostgreSQL NOTIFY with a grace fetch, and a
 * last_seq reconciler. Connections replay with the race-safe algorithm of §9.3.
 */
export class Hub {
  readonly hooks: HubHooks;
  private readonly rooms = new Map<string, Room>();
  private readonly roomsByStream = new Map<string, Room>();
  private readonly loading = new Map<string, Promise<Room | null>>();
  /** Highest NOTIFY seq seen per stream, so a room created later can catch up at once. */
  private readonly notified = new Map<string, number>();
  private readonly conns = new Set<Conn>();
  private readonly ipCounts = new Map<string, number>();
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024,
    perMessageDeflate: false,
    clientTracking: false,
  });
  /** Streams watched on the other servers, by server. */
  private readonly watchedElsewhere = new Map<string, { streamIds: string[]; at: number }>();
  private readonly trust: (addr: string, i: number) => boolean;
  private listenClient: pg.Client | null = null;
  private listenPidValue: number | null = null;
  private server: Server | null = null;
  private timers: NodeJS.Timeout[] = [];
  private reconciling = false;
  private stopped = false;
  private ready = false;

  constructor(private readonly o: HubOptions) {
    this.hooks = o.hooks ?? {};
    const t = o.trustProxy;
    this.trust =
      t === true
        ? () => true
        : t === false
          ? () => false
          : proxyaddr.compile(t.split(',').map((s) => s.trim()));
    o.metrics.gauge('krikbuzz_ws_connections', 'Open WebSocket connections', () => this.conns.size);
  }

  get connectionCount(): number {
    return this.conns.size;
  }

  get listenPid(): number | null {
    return this.listenPidValue;
  }

  private watchedHere(): string[] {
    return [...this.roomsByStream].filter(([, r]) => r.members.size > 0).map(([id]) => id);
  }

  /** Streams at least one person is connected to, on this server or another. */
  watchedStreams(): string[] {
    const ids = new Set(this.watchedHere());
    for (const { streamIds, at } of this.watchedElsewhere.values()) {
      if (Date.now() - at < WATCHING_VALID_MS) for (const id of streamIds) ids.add(id);
    }
    return [...ids];
  }

  private onBusMessage(from: string, m: BusMessage): void {
    if (m.kind === 'watching') {
      this.watchedElsewhere.set(from, { streamIds: m.streamIds, at: Date.now() });
    } else if (m.kind === 'event') {
      this.rooms.get(m.publicId)?.ingestEvent(eventFrame(m.ev));
    } else if (this.hooks.pausePublication !== true) {
      // Same path as a local ball: repeats are dropped and gaps filled from PostgreSQL.
      const { dto, committedAt } = m;
      this.roomsByStream
        .get(m.streamId)
        ?.ingest(ballFrame({ dto, committedAt: new Date(committedAt) }));
    }
  }

  publicIdOf(streamId: string): string | undefined {
    return this.roomsByStream.get(streamId)?.publicId;
  }

  room(publicId: string): Room | undefined {
    return this.rooms.get(publicId);
  }

  /**
   * Boot order (plan §9.4): LISTEN first, then read last_seq per stream, then accept
   * upgrades. A ball committed during boot is either ≤ the read last_seq or notified after.
   */
  async start(server: Server): Promise<void> {
    await this.connectListen();
    const { bus } = this.o;
    if (bus !== undefined) {
      bus.onMessage((from, m) => {
        this.onBusMessage(from, m);
      });
      await bus.start();
      this.timers.push(
        setInterval(() => {
          bus.send({ kind: 'watching', streamIds: this.watchedHere() });
        }, WATCHING_EVERY_MS),
      );
    }
    await this.hooks.afterListen?.();
    const streams = await this.o.pool.query<StreamRow>(
      'SELECT id, public_id, last_seq, stream_instance_id FROM match_streams',
    );
    for (const s of streams.rows) this.addRoom(s);
    await this.hooks.afterRead?.();
    this.server = server;
    server.on('upgrade', this.onUpgrade);
    this.timers.push(setInterval(() => void this.reconcile(), this.o.reconcileMs ?? 250));
    this.timers.push(
      setInterval(() => {
        this.heartbeat();
      }, this.o.heartbeatMs ?? 20_000),
    );
    for (const t of this.timers) t.unref();
    this.ready = true;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ready = false;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.server?.off('upgrade', this.onUpgrade);
    for (const c of this.conns) c.close(WS_CLOSE.serviceRestart, 'server_restart');
    const client = this.listenClient;
    this.listenClient = null;
    await client?.end().catch(() => undefined);
    await this.o.bus?.stop();
  }

  /**
   * In-process publication after commit acknowledgement. Never throws: a failure here is
   * recovered by NOTIFY and the reconciler.
   */
  async publishCommitted(d: CommittedDelivery): Promise<void> {
    try {
      const room = this.roomsByStream.get(d.streamId);
      if (room === undefined || this.hooks.pausePublication === true) {
        this.writePublication(d, null);
        return;
      }
      const [src] = await fetchBalls(this.o.pool, d.streamId, d.seq - 1, d.seq, 1);
      if (src === undefined) return;
      const f = ballFrame({ dto: src.dto, committedAt: d.committedAt });
      const before = room.lastBroadcastSeq;
      room.ingest(f);
      this.o.bus?.send({
        kind: 'ball',
        streamId: d.streamId,
        dto: src.dto,
        committedAt: d.committedAt.toISOString(),
      });
      const publishedAt = new Date();
      if (room.lastBroadcastSeq >= d.seq && before < d.seq) {
        this.o.metrics.commitToBroadcastMs.observe(publishedAt.getTime() - d.committedAt.getTime());
      }
      this.writePublication(d, publishedAt);
      await this.publishPredictionEvents(room.publicId, d);
      if (d.inningsEnded) {
        this.publishEvent(room.publicId, {
          type: 'match_status',
          id: `ms:${String(d.cycleNo)}:innings_complete:${String(src.dto.innings)}`,
          matchId: room.publicId,
          cycle: d.cycleNo,
          status: d.matchEnded ? 'completed' : 'innings_complete',
          innings: src.dto.innings === 2 ? 2 : 1,
          result: null,
        });
      }
      if (d.matchEnded) {
        const r = await this.o.pool.query<{ result_text: string | null }>(
          'SELECT result_text FROM matches WHERE id = $1',
          [d.matchId],
        );
        this.publishEvent(room.publicId, {
          type: 'match_status',
          id: `ms:${String(d.cycleNo)}:completed`,
          matchId: room.publicId,
          cycle: d.cycleNo,
          status: 'completed',
          result: r.rows[0]?.result_text ?? null,
        });
        this.publishEvent(room.publicId, {
          type: 'match_status',
          id: `ms:${String(d.cycleNo + 1)}:new_cycle`,
          matchId: room.publicId,
          cycle: d.cycleNo + 1,
          status: 'new_cycle',
        });
      }
    } catch (err) {
      this.o.log.warn({ err, seq: d.seq }, 'local publish failed; NOTIFY/reconciler will recover');
    }
  }

  /** Clients can re-read this state over HTTP (plan §9.9), so a failure is only logged. */
  private async publishPredictionEvents(publicId: string, d: CommittedDelivery): Promise<void> {
    try {
      for (const ev of await predictionEvents(this.o.pool, publicId, d)) {
        this.publishEvent(publicId, ev);
      }
    } catch (err) {
      this.o.log.warn({ err, seq: d.seq }, 'prediction events were not published');
    }
  }

  publishEvent(publicId: string, ev: NonBallEvent): void {
    this.rooms.get(publicId)?.ingestEvent(eventFrame(ev));
    this.o.bus?.send({ kind: 'event', publicId, ev });
  }

  /** Runs the last_seq reconciler once (also on LISTEN reconnect). */
  async reconcile(): Promise<void> {
    if (this.reconciling || this.stopped || this.hooks.pausePublication === true) return;
    if (this.roomsByStream.size === 0) return;
    this.reconciling = true;
    try {
      const r = await this.o.pool.query<{ id: string; last_seq: number }>(
        'SELECT id, last_seq FROM match_streams WHERE id = ANY($1::uuid[])',
        [[...this.roomsByStream.keys()]],
      );
      for (const row of r.rows) {
        const room = this.roomsByStream.get(row.id);
        if (room !== undefined && row.last_seq > room.lastBroadcastSeq) {
          this.o.metrics.inc(
            'krikbuzz_reconciler_repairs_total',
            'Gaps found by the last_seq reconciler',
          );
          void room.repairGap(row.last_seq);
        }
      }
    } catch (err) {
      this.o.log.warn({ err }, 'reconciler query failed');
    } finally {
      this.reconciling = false;
    }
  }

  // ------------------------------------------------------------------ rooms

  private addRoom(s: StreamRow): Room {
    const existing = this.rooms.get(s.public_id);
    if (existing !== undefined) return existing;
    const room = new Room(
      s.public_id,
      s.id,
      s.stream_instance_id,
      s.last_seq,
      {
        fetch: async (after, upTo, limit) =>
          (await fetchBalls(this.o.pool, s.id, after, upTo, limit)).map((b) => ballFrame(b)),
        onError: (err) => {
          this.o.log.warn({ err, stream: s.public_id }, 'gap repair failed');
        },
      },
      this.o.ringCapacity ?? 2000,
    );
    this.rooms.set(s.public_id, room);
    this.roomsByStream.set(s.id, room);
    const seen = this.notified.get(s.id);
    if (seen !== undefined && seen > room.lastBroadcastSeq) void room.repairGap(seen);
    return room;
  }

  private async getRoom(publicId: string): Promise<Room | null> {
    const known = this.rooms.get(publicId);
    if (known !== undefined) return known;
    let p = this.loading.get(publicId);
    if (p === undefined) {
      p = (async () => {
        try {
          const r = await this.o.pool.query<StreamRow>(
            'SELECT id, public_id, last_seq, stream_instance_id FROM match_streams WHERE public_id = $1',
            [publicId],
          );
          const s = r.rows[0];
          return s === undefined ? null : this.addRoom(s);
        } finally {
          this.loading.delete(publicId);
        }
      })();
      this.loading.set(publicId, p);
    }
    return p;
  }

  // ------------------------------------------------------------------ LISTEN

  private async connectListen(): Promise<void> {
    const client = new pg.Client({ connectionString: this.o.connectionString });
    client.on('error', (err) => {
      this.o.log.warn({ err }, 'LISTEN connection error');
      this.onListenLost(client);
    });
    client.on('end', () => {
      this.onListenLost(client);
    });
    client.on('notification', (msg) => {
      if (msg.channel === BALL_NOTIFY_CHANNEL && msg.payload !== undefined)
        this.onNotify(msg.payload);
    });
    await client.connect();
    await client.query(`LISTEN ${BALL_NOTIFY_CHANNEL}`);
    const pid = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    this.listenPidValue = pid.rows[0]?.pid ?? null;
    this.listenClient = client;
  }

  private onListenLost(client: pg.Client): void {
    if (this.listenClient !== client) return;
    this.listenClient = null;
    this.listenPidValue = null;
    void client.end().catch(() => undefined);
    if (this.stopped) return;
    this.o.metrics.inc('krikbuzz_listen_reconnects_total', 'LISTEN connection re-establishments');
    const retry = (delay: number) => {
      const t = setTimeout(() => {
        if (this.stopped) return;
        this.connectListen()
          .then(() => this.reconcile())
          .catch((err: unknown) => {
            this.o.log.warn({ err }, 'LISTEN reconnect failed');
            retry(Math.min(delay * 2, 5000));
          });
      }, delay);
      t.unref();
    };
    retry(200);
  }

  private onNotify(payload: string): void {
    let streamId: string;
    let seq: number;
    try {
      const p = JSON.parse(payload) as { streamId?: unknown; seq?: unknown };
      if (typeof p.streamId !== 'string' || typeof p.seq !== 'number') return;
      streamId = p.streamId;
      seq = p.seq;
    } catch {
      return;
    }
    if (seq > (this.notified.get(streamId) ?? 0)) this.notified.set(streamId, seq);
    const room = this.roomsByStream.get(streamId);
    if (room === undefined || this.hooks.pausePublication === true) return;
    if (seq <= room.lastBroadcastSeq) return;
    // Grace period: the committing instance's in-process ingest normally arrives first.
    const t = setTimeout(() => {
      if (this.hooks.pausePublication !== true && seq > room.lastBroadcastSeq) {
        this.o.metrics.inc(
          'krikbuzz_notify_repairs_total',
          'Balls fetched after a NOTIFY grace period',
        );
        void room.repairGap(seq);
      }
    }, this.o.notifyGraceMs ?? 150);
    t.unref();
  }

  private writePublication(d: CommittedDelivery, publishedAt: Date | null): void {
    // Audit only (plan §6.3): asynchronous, never on the critical path.
    this.o.pool
      .query(
        `INSERT INTO ball_publications (stream_id, seq, instance_id, committed_at, published_local_at)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [d.streamId, d.seq, this.o.instanceId, d.committedAt, publishedAt ?? new Date()],
      )
      .then(() => {
        this.o.metrics.inc(
          'krikbuzz_ball_publications_written_total',
          'ball_publications rows written',
        );
      })
      .catch((err: unknown) => {
        this.o.metrics.inc(
          'krikbuzz_ball_publications_failed_total',
          'ball_publications writes that failed',
        );
        this.o.log.warn({ err, seq: d.seq }, 'ball_publications write failed');
      });
  }

  // ------------------------------------------------------------------ upgrade

  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    void this.handleUpgrade(req, socket, head).catch((err: unknown) => {
      this.o.log.error({ err }, 'upgrade failed');
      reject(socket, 500, 'INTERNAL_ERROR', 'Internal server error');
    });
  };

  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      reject(socket, 404, 'NOT_FOUND', 'Not found');
      return;
    }
    if (!this.ready) {
      reject(socket, 503, 'NOT_READY', 'Realtime hub is starting');
      return;
    }
    const matchId = url.searchParams.get('matchId');
    if (matchId === null || !/^[a-z0-9-]{1,32}$/.test(matchId)) {
      reject(
        socket,
        matchId === null ? 400 : 404,
        matchId === null ? 'VALIDATION_ERROR' : 'MATCH_NOT_FOUND',
        'matchId is required and must name a match',
      );
      return;
    }
    const sinceRaw = url.searchParams.get('since');
    let since: number | null = null;
    if (sinceRaw !== null) {
      if (!/^\d{1,16}$/.test(sinceRaw) || Number(sinceRaw) > MAX_SINCE) {
        reject(socket, 400, 'VALIDATION_ERROR', 'since must be an integer between 0 and 2^53-1');
        return;
      }
      since = Number(sinceRaw);
    }
    let types: Set<EventType> | null = null;
    const typesRaw = url.searchParams.get('types');
    if (typesRaw !== null) {
      const list = typesRaw.split(',').filter((t) => t.length > 0);
      const known = new Set<string>(EVENT_TYPES);
      if (list.length === 0 || list.some((t) => !known.has(t))) {
        reject(
          socket,
          400,
          'VALIDATION_ERROR',
          `types must be a comma list of: ${EVENT_TYPES.join(', ')}`,
        );
        return;
      }
      types = new Set(list as EventType[]);
    }
    const origin = req.headers.origin;
    if (
      origin !== undefined &&
      this.o.allowedOrigins.length > 0 &&
      !this.o.allowedOrigins.includes(origin)
    ) {
      reject(socket, 403, 'FORBIDDEN', 'Origin not allowed');
      return;
    }
    const ip = proxyaddr(req, this.trust);
    const count = this.ipCounts.get(ip) ?? 0;
    if (count >= this.o.maxConnectionsPerIp) {
      reject(socket, 429, 'RATE_LIMITED', 'Too many connections from this address');
      return;
    }
    this.ipCounts.set(ip, count + 1); // reserved before the await below
    const upgrade = { accepted: false };
    try {
      const room = await this.getRoom(matchId);
      if (room === null) {
        reject(socket, 404, 'MATCH_NOT_FOUND', `Match ${matchId} not found`);
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        upgrade.accepted = true;
        this.onConnection(ws, room, since, types, url.searchParams.get('hello') === '1', ip);
      });
    } finally {
      // handleUpgrade calls back synchronously on success; otherwise release the slot.
      if (!upgrade.accepted) this.releaseIp(ip);
    }
  }

  private releaseIp(ip: string): void {
    const n = (this.ipCounts.get(ip) ?? 1) - 1;
    if (n <= 0) this.ipCounts.delete(ip);
    else this.ipCounts.set(ip, n);
  }

  // ------------------------------------------------------------------ connection

  private onConnection(
    ws: WebSocket,
    room: Room,
    since: number | null,
    types: Set<EventType> | null,
    hello: boolean,
    ip: string,
  ): void {
    const conn = new Conn(ws, {
      types,
      hello,
      onSlowConsumer: () => {
        this.o.metrics.inc(
          'krikbuzz_ws_slow_consumer_closes_total',
          'Connections closed as slow consumers',
        );
      },
    });
    this.conns.add(conn);
    ws.on('pong', () => {
      conn.alive = true;
    });
    ws.on('message', (data) => {
      if (!conn.hello) return;
      try {
        const msg = JSON.parse(rawText(data)) as { type?: unknown };
        if (msg.type === 'ping') conn.sendNow('{"type":"pong"}');
      } catch {
        // Other client frames are ignored (plan §9.6).
      }
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      conn.markClosing();
      room.members.delete(conn);
      this.conns.delete(conn);
      this.releaseIp(ip);
    });
    void this.replay(conn, room, since).catch((err: unknown) => {
      this.o.log.warn({ err }, 'replay failed');
      conn.close(WS_CLOSE.internal, 'replay_failed');
    });
  }

  /** The race-safe replay algorithm of plan §9.3. */
  private async replay(conn: Conn, room: Room, since: number | null): Promise<void> {
    // ---- synchronous block: no await, so no ingest can interleave ----
    room.members.add(conn); // (1) from now on every ingested frame reaches conn's buffers
    let hwm = room.lastBroadcastSeq; // (3) every seq ≤ hwm was committed and broadcast
    let start = since ?? hwm;
    conn.lastSentSeq = start;
    if (conn.hello) {
      conn.sendNow(
        JSON.stringify({
          type: 'hello',
          matchId: room.publicId,
          lastSeq: hwm,
          streamInstanceId: room.streamInstanceId,
          serverTime: Date.now(),
          instance: this.o.instanceId,
        }),
      );
    }
    // ---- end synchronous block ----
    await this.hooks.afterRegister?.(conn);

    if (start > hwm) {
      // Client ahead of THIS hub: verify against PostgreSQL, never the hub's own view.
      const r = await this.o.pool.query<{ last_seq: number }>(
        'SELECT last_seq FROM match_streams WHERE id = $1',
        [room.streamId],
      );
      const dbLast = r.rows[0]?.last_seq ?? 0;
      if (start <= dbLast) {
        void room.repairGap(dbLast); // hub merely lagging: its balls ≤ start are deduped below
        hwm = start;
      } else {
        if (conn.hello)
          conn.sendNow(JSON.stringify({ type: 'notice', code: 'SINCE_AHEAD', lastSeq: dbLast }));
        start = hwm = Math.max(hwm, dbLast);
        conn.lastSentSeq = start;
      }
    }

    // (4) replay start+1 … hwm in ascending pages, from the ring or PostgreSQL.
    if (!conn.wants('ball')) conn.lastSentSeq = Math.max(conn.lastSentSeq, hwm);
    let cursor = conn.lastSentSeq;
    while (cursor < hwm) {
      const upTo = Math.min(hwm, cursor + REPLAY_PAGE);
      const page: Frame[] = room.ring.covers(cursor + 1)
        ? room.ring.slice(cursor + 1, upTo)
        : (await fetchBalls(this.o.pool, room.streamId, cursor, upTo, REPLAY_PAGE)).map((b) =>
            ballFrame(b),
          );
      if (conn.isClosing()) return;
      if (page.length === 0) throw new Error(`replay found no balls after seq ${String(cursor)}`);
      for (const f of page) {
        await conn.sendPaced(f.json);
        if (conn.isClosing()) return;
        conn.lastSentSeq = f.seq ?? conn.lastSentSeq;
      }
      this.o.metrics.inc(
        'krikbuzz_ws_replay_frames_total',
        'Ball frames sent by replay',
        page.length,
      );
      cursor = conn.lastSentSeq;
    }

    // (5)(6) drain live balls buffered during replay: dedupe, and fill holes from PostgreSQL.
    for (;;) {
      if (conn.isClosing()) return;
      const f = conn.ballBuffer.shift();
      if (f === undefined) break;
      const seq = f.seq ?? 0;
      if (seq <= conn.lastSentSeq) continue;
      if (seq > conn.lastSentSeq + 1) {
        const gap = await fetchBalls(
          this.o.pool,
          room.streamId,
          conn.lastSentSeq,
          seq - 1,
          seq - 1 - conn.lastSentSeq,
        );
        for (const g of gap) {
          if (conn.wants('ball')) await conn.sendPaced(ballFrame(g).json);
          if (conn.isClosing()) return;
          conn.lastSentSeq = g.dto.seq;
        }
      }
      if (conn.wants('ball')) await conn.sendPaced(f.json);
      if (conn.isClosing()) return;
      conn.lastSentSeq = seq;
    }

    // (7) atomic switch, one synchronous turn: flush events (enqueue only), go LIVE.
    const seen = new Set<string>();
    for (const e of conn.eventBuffer) {
      if (e.id !== undefined && seen.has(e.id)) continue;
      if (e.id !== undefined) seen.add(e.id);
      conn.sendNow(e.json);
    }
    conn.eventBuffer = [];
    conn.state = 'LIVE';
    if (conn.hello)
      conn.sendNow(JSON.stringify({ type: 'replay_complete', lastSeq: conn.lastSentSeq }));
  }

  private heartbeat(): void {
    for (const c of this.conns) {
      if (!c.alive) {
        c.markClosing();
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
  }
}

function reject(socket: Duplex, status: number, code: string, message: string): void {
  if (socket.destroyed) return;
  const body = JSON.stringify(errorEnvelope(code, message));
  const reason: Record<number, string> = {
    400: 'Bad Request',
    403: 'Forbidden',
    404: 'Not Found',
    429: 'Too Many Requests',
    500: 'Internal Server Error',
    503: 'Service Unavailable',
  };
  socket.end(
    `HTTP/1.1 ${String(status)} ${reason[status] ?? 'Error'}\r\n` +
      'Content-Type: application/json; charset=utf-8\r\n' +
      `Content-Length: ${String(Buffer.byteLength(body))}\r\n` +
      'Connection: close\r\n\r\n' +
      body,
  );
}

function rawText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(new Uint8Array(data)).toString('utf8');
}
