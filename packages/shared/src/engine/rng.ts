/**
 * Stateless seeded PRNG (plan P3-T08). A generator is derived from integer keys, e.g.
 * (match seed, innings, delivery index), so any delivery can be reproduced after a
 * restart without persisting generator state.
 */

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [0, n). */
  int(n: number): number;
  /** Picks a value with probability proportional to its weight; zero weights never win. */
  weighted<T>(items: readonly (readonly [T, number])[]): T;
}

const TWO_32 = 4_294_967_296;

function murmurMix(h: number, k: number): number {
  let x = Math.imul(k, 0xcc9e2d51);
  x = (x << 15) | (x >>> 17);
  x = Math.imul(x, 0x1b873593);
  let y = h ^ x;
  y = (y << 13) | (y >>> 19);
  return (Math.imul(y, 5) + 0xe6546b64) | 0;
}

function fmix32(h: number): number {
  let x = h ^ (h >>> 16);
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

/** Hashes non-negative safe integers (up to 2^53 − 1) into a 32-bit seed. */
export function hashKeys(...keys: readonly number[]): number {
  let h = 0x9e3779b9;
  for (const k of keys) {
    if (!Number.isSafeInteger(k) || k < 0) {
      throw new RangeError(`rng key must be a non-negative safe integer, got ${String(k)}`);
    }
    h = murmurMix(h, k >>> 0);
    h = murmurMix(h, Math.floor(k / TWO_32) >>> 0);
  }
  return fmix32(h ^ (keys.length * 4));
}

/** mulberry32: small, fast and good enough for simulation. */
export function createRng(seed32: number): Rng {
  let a = seed32 >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / TWO_32;
  };
  return {
    next,
    int(n) {
      if (!Number.isInteger(n) || n < 1)
        throw new RangeError(`int(n) needs n >= 1, got ${String(n)}`);
      return Math.floor(next() * n);
    },
    weighted<T>(items: readonly (readonly [T, number])[]): T {
      const live = items.filter(([, w]) => w > 0);
      const [first, ...rest] = live;
      if (first === undefined)
        throw new RangeError('weighted() needs at least one positive weight');
      const total = live.reduce((s, [, w]) => s + w, 0);
      let r = next() * total;
      let chosen = first;
      if (r >= first[1]) {
        r -= first[1];
        for (const item of rest) {
          chosen = item;
          if (r < item[1]) break;
          r -= item[1];
        }
      }
      return chosen[0];
    },
  };
}

/** A generator keyed by integers, e.g. rngFor(seed, inningsNo, deliveryIndex). */
export function rngFor(...keys: readonly number[]): Rng {
  return createRng(hashKeys(...keys));
}

/** Purpose tags so streams for different decisions never collide. */
export const RNG_TAG = {
  delivery: 1,
  bowler: 2,
  toss: 3,
} as const;
