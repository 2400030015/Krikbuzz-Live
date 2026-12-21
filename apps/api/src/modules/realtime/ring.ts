import type { Frame } from './frames.js';

/** The most recent ball frames of a room, contiguous by seq (plan §9.2: 2,000 frames). */
export class Ring {
  private buf: Frame[] = [];

  constructor(readonly capacity = 2000) {}

  /** Frames are pushed in strictly increasing, contiguous seq order by the room. */
  push(f: Frame): void {
    this.buf.push(f);
    if (this.buf.length > this.capacity) this.buf.shift();
  }

  get size(): number {
    return this.buf.length;
  }

  get firstSeq(): number | undefined {
    return this.buf[0]?.seq;
  }

  get lastSeq(): number | undefined {
    return this.buf.at(-1)?.seq;
  }

  covers(seq: number): boolean {
    const first = this.firstSeq;
    const last = this.lastSeq;
    return first !== undefined && last !== undefined && seq >= first && seq <= last;
  }

  /** Frames with `from ≤ seq ≤ to` (a copy); call only when `covers(from)`. */
  slice(from: number, to: number): Frame[] {
    const first = this.firstSeq ?? from;
    return this.buf.slice(from - first, to - first + 1);
  }
}
