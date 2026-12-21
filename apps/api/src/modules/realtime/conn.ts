import type { WebSocket } from 'ws';
import { WS_CLOSE, type EventType } from '@krikbuzz/shared';
import type { Frame } from './frames.js';
import type { RoomMember } from './room.js';

export const BALL_BUFFER_CAP = 3000;
export const EVENT_BUFFER_CAP = 500;
/** Replay pauses while the socket has more than this queued (plan §9.3). */
export const REPLAY_PAUSE_BYTES = 256 * 1024;
/** A LIVE socket with more than this queued is a slow consumer (plan §9.7). */
export const LIVE_MAX_BYTES = 1024 * 1024;

export type ConnState = 'REPLAYING' | 'LIVE' | 'CLOSING';

export interface ConnOptions {
  types: ReadonlySet<EventType> | null;
  hello: boolean;
  onSlowConsumer: () => void;
}

/**
 * One WebSocket subscriber (plan §9.2). While REPLAYING, live frames are buffered (bounded);
 * once LIVE they are sent directly. `lastSentSeq` advances for every ball handled, even when
 * the `types` filter excludes balls, so dedupe and gap detection stay exact.
 */
export class Conn implements RoomMember {
  state: ConnState = 'REPLAYING';
  lastSentSeq = 0;
  ballBuffer: Frame[] = [];
  eventBuffer: Frame[] = [];
  alive = true;
  /** Peak ballBuffer length, for tests and metrics (memory bound). */
  maxBallBuffer = 0;

  constructor(
    readonly ws: WebSocket,
    private readonly opts: ConnOptions,
  ) {}

  get hello(): boolean {
    return this.opts.hello;
  }

  /** A method, so callers re-read the state after an await (no stale narrowing). */
  isClosing(): boolean {
    return this.state === 'CLOSING';
  }

  wants(type: EventType): boolean {
    return this.opts.types === null || this.opts.types.has(type);
  }

  deliverBall(f: Frame): void {
    if (this.state === 'CLOSING') return;
    if (this.state === 'REPLAYING') {
      this.ballBuffer.push(f);
      if (this.ballBuffer.length > this.maxBallBuffer) this.maxBallBuffer = this.ballBuffer.length;
      if (this.ballBuffer.length > BALL_BUFFER_CAP) this.slowConsumer();
      return;
    }
    const seq = f.seq ?? 0;
    if (seq <= this.lastSentSeq) return;
    if (seq > this.lastSentSeq + 1) {
      // The room only broadcasts contiguous seqs, so this cannot happen; if it ever did,
      // closing makes the client resume from its last seq through the replay path.
      this.close(WS_CLOSE.internal, 'sequence_gap');
      return;
    }
    if (this.wants('ball')) this.sendLive(f.json);
    this.lastSentSeq = seq;
  }

  deliverEvent(f: Frame): void {
    if (this.state === 'CLOSING' || !this.wants(f.type)) return;
    if (this.state === 'REPLAYING') {
      this.eventBuffer.push(f);
      if (this.eventBuffer.length > EVENT_BUFFER_CAP) this.slowConsumer();
      return;
    }
    this.sendLive(f.json);
  }

  /** Enqueue without waiting; used for LIVE frames and the synchronous LIVE switch. */
  sendNow(json: string): void {
    if (this.state !== 'CLOSING') this.ws.send(json);
  }

  /** Replay send: waits while the socket is backed up so memory stays bounded. */
  async sendPaced(json: string): Promise<void> {
    while (this.ws.bufferedAmount > REPLAY_PAUSE_BYTES && this.state !== 'CLOSING') {
      await new Promise((r) => setTimeout(r, 5));
    }
    this.sendNow(json);
  }

  close(code: number, reason: string): void {
    if (this.state === 'CLOSING') return;
    this.markClosing();
    this.ws.close(code, reason);
  }

  /** Frees buffers; the replay loop sees CLOSING and exits. */
  markClosing(): void {
    this.state = 'CLOSING';
    this.ballBuffer = [];
    this.eventBuffer = [];
  }

  private sendLive(json: string): void {
    if (this.ws.bufferedAmount > LIVE_MAX_BYTES) {
      this.slowConsumer();
      return;
    }
    this.sendNow(json);
  }

  private slowConsumer(): void {
    this.opts.onSlowConsumer();
    this.close(WS_CLOSE.slowConsumer, 'slow_consumer');
  }
}
