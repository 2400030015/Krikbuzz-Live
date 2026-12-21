import type { Frame } from './frames.js';
import { Ring } from './ring.js';

export const PENDING_CAP = 5000;
const REPAIR_PAGE = 500;

/** What a room needs from a connection (implemented by Conn). */
export interface RoomMember {
  deliverBall(f: Frame): void;
  deliverEvent(f: Frame): void;
}

export interface RoomDeps {
  /** Ball frames `after < seq ≤ upTo`, ascending, from PostgreSQL. */
  fetch(after: number, upTo: number, limit: number): Promise<Frame[]>;
  onBroadcast?(f: Frame): void;
  onError(err: unknown): void;
}

/**
 * Per-stream fan-out state (plan §9.2, §9.4). `ingest` is idempotent and order-restoring:
 * duplicates are dropped, early frames wait in `pending`, and a hole is filled from
 * PostgreSQL by a single-flight repair. Only contiguous frames are ever broadcast.
 */
export class Room {
  lastBroadcastSeq: number;
  readonly pending = new Map<number, Frame>();
  readonly members = new Set<RoomMember>();
  readonly ring: Ring;
  private repairing: Promise<void> | null = null;
  private repairTarget = 0;

  constructor(
    readonly publicId: string,
    readonly streamId: string,
    readonly streamInstanceId: string,
    lastSeq: number,
    private readonly deps: RoomDeps,
    ringCapacity = 2000,
  ) {
    this.lastBroadcastSeq = lastSeq;
    this.ring = new Ring(ringCapacity);
  }

  ingest(f: Frame): void {
    const seq = f.seq;
    if (seq === undefined || seq <= this.lastBroadcastSeq) return;
    if (seq > this.lastBroadcastSeq + 1) {
      if (this.pending.size < PENDING_CAP) this.pending.set(seq, f);
      void this.repairGap(seq - 1);
      return;
    }
    this.broadcast(f);
    for (;;) {
      const next = this.pending.get(this.lastBroadcastSeq + 1);
      if (next === undefined) break;
      this.pending.delete(this.lastBroadcastSeq + 1);
      this.broadcast(next);
    }
    for (const k of this.pending.keys()) if (k <= this.lastBroadcastSeq) this.pending.delete(k);
  }

  ingestEvent(f: Frame): void {
    for (const m of this.members) m.deliverEvent(f);
  }

  /** Fetches and ingests every ball up to `upTo`; concurrent calls share one repair. */
  repairGap(upTo: number): Promise<void> {
    if (upTo > this.repairTarget) this.repairTarget = upTo;
    if (this.repairing !== null) return this.repairing;
    if (this.lastBroadcastSeq >= this.repairTarget) return Promise.resolve();
    this.repairing = (async () => {
      try {
        while (this.lastBroadcastSeq < this.repairTarget) {
          const frames = await this.deps.fetch(
            this.lastBroadcastSeq,
            this.repairTarget,
            REPAIR_PAGE,
          );
          if (frames.length === 0) break;
          for (const f of frames) this.ingest(f);
        }
      } catch (err) {
        this.deps.onError(err);
      } finally {
        this.repairing = null;
      }
    })();
    return this.repairing;
  }

  private broadcast(f: Frame): void {
    this.lastBroadcastSeq = f.seq ?? this.lastBroadcastSeq;
    this.ring.push(f);
    for (const m of this.members) m.deliverBall(f);
    this.deps.onBroadcast?.(f);
  }
}
