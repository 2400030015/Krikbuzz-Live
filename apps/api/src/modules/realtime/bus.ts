import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { BallDTO, NonBallEvent } from '@krikbuzz/shared';

/** What servers tell each other, so fans on any of them see the same thing. */
export type BusMessage =
  | { kind: 'ball'; streamId: string; dto: BallDTO; committedAt: string }
  | { kind: 'event'; publicId: string; ev: NonBallEvent }
  /** The streams somebody is watching on the sending server. */
  | { kind: 'watching'; streamIds: string[] };

export interface Bus {
  send(m: BusMessage): void;
  /** Messages from the other servers, never our own. */
  onMessage(cb: (from: string, m: BusMessage) => void): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

const CHANNEL = 'krikbuzz:live';

/**
 * Redis pub/sub. It only makes delivery to other servers fast: without Redis every ball still
 * reaches them through PostgreSQL, and chat and leaderboards are re-read over HTTP.
 */
export function redisBus(
  url: string,
  log: { warn(o: object, m?: string): void },
  channel = CHANNEL,
): Bus {
  const me = randomUUID();
  const options = {
    lazyConnect: true,
    connectTimeout: 3_000,
    retryStrategy: (n: number) => Math.min(n * 200, 3_000),
  };
  // Never queue while Redis is away: a late score is worse than none.
  const pub = new Redis(url, { ...options, enableOfflineQueue: false, maxRetriesPerRequest: 0 });
  const sub = new Redis(url, options);
  let up = true;
  const down = (err: unknown) => {
    if (up) log.warn({ err }, 'Redis is not reachable; balls still arrive through PostgreSQL');
    up = false;
  };
  pub.on('error', down);
  sub.on('error', down);
  pub.on('ready', () => {
    up = true;
  });
  return {
    send(m) {
      pub.publish(channel, JSON.stringify({ from: me, m })).catch(down);
    },
    onMessage(cb) {
      sub.on('message', (_channel, text) => {
        const { from, m } = JSON.parse(text) as { from: string; m: BusMessage };
        if (from !== me) cb(from, m);
      });
    },
    async start() {
      // Starting must not depend on Redis: both keep trying in the background.
      void pub.connect().catch(down);
      const ready = sub
        .connect()
        .then(() => sub.subscribe(channel))
        .catch(down);
      await Promise.race([ready, new Promise((r) => setTimeout(r, 3_000).unref())]);
    },
    stop() {
      pub.disconnect();
      sub.disconnect();
      return Promise.resolve();
    },
  };
}
