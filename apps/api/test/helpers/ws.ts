import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { buildApp, type BuildAppOptions } from '../../src/app.js';
import type { DbHandle } from '../../src/db/client.js';
import { testConfig } from './app.js';

export interface WsApp {
  app: FastifyInstance;
  base: string;
  wsBase: string;
  close(): Promise<void>;
}

/** A listening app (real HTTP server) so WebSocket upgrades can be exercised. */
export async function startWsApp(
  db: DbHandle,
  options: { env?: Record<string, string> } & Pick<
    BuildAppOptions,
    'realtime' | 'push' | 'llm'
  > = {},
): Promise<WsApp> {
  const app = buildApp({
    config: testConfig(options.env),
    db,
    logger: false,
    realtime: options.realtime ?? {},
    ...(options.push === undefined ? {} : { push: options.push }),
    ...(options.llm === undefined ? {} : { llm: options.llm }),
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = app.server.address() as AddressInfo;
  return {
    app,
    base: `http://127.0.0.1:${String(port)}`,
    wsBase: `ws://127.0.0.1:${String(port)}`,
    close: () => app.close(),
  };
}

export interface Frame {
  type: string;
  seq?: number;
  id?: string;
  [k: string]: unknown;
}

export interface Client {
  ws: WebSocket;
  frames: Frame[];
  raw: string[];
  received: Map<number, number>;
  closeCode: Promise<number>;
  balls(): Frame[];
  seqs(): number[];
  waitFor(pred: (c: Client) => boolean, timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

export function connect(url: string, headers: Record<string, string> = {}): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers, perMessageDeflate: false });
    const frames: Frame[] = [];
    const raw: string[] = [];
    const received = new Map<number, number>();
    let resolveClose: (code: number) => void = () => undefined;
    const closeCode = new Promise<number>((r) => {
      resolveClose = r;
    });
    const client: Client = {
      ws,
      frames,
      raw,
      received,
      closeCode,
      balls: () => frames.filter((f) => f.type === 'ball'),
      seqs: () => client.balls().map((f) => f.seq as number),
      waitFor: async (pred, timeoutMs = 10_000) => {
        const until = Date.now() + timeoutMs;
        while (!pred(client)) {
          if (Date.now() > until)
            throw new Error(`timeout; seqs=${JSON.stringify(client.seqs().slice(-20))}`);
          await new Promise((r) => setTimeout(r, 5));
        }
      },
      close: () =>
        new Promise<void>((r) => {
          if (ws.readyState === WebSocket.CLOSED) {
            r();
            return;
          }
          ws.once('close', () => {
            r();
          });
          ws.close();
        }),
    };
    ws.on('message', (data) => {
      const s = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(new Uint8Array(data)).toString('utf8');
      raw.push(s);
      const f = JSON.parse(s) as Frame;
      frames.push(f);
      if (f.type === 'ball' && typeof f.seq === 'number') received.set(f.seq, Date.now());
    });
    ws.on('close', (code) => {
      resolveClose(code);
    });
    ws.once('open', () => {
      resolve(client);
    });
    ws.once('unexpected-response', (_req, res) => {
      reject(
        Object.assign(new Error(`HTTP ${String(res.statusCode)}`), { status: res.statusCode }),
      );
    });
    ws.once('error', reject);
  });
}

/** Resolves to the HTTP status of a rejected upgrade. */
export async function upgradeStatus(
  url: string,
  headers: Record<string, string> = {},
): Promise<number> {
  try {
    const c = await connect(url, headers);
    await c.close();
    return 101;
  } catch (err) {
    return (err as { status?: number }).status ?? -1;
  }
}

export const strictlyPlusOne = (seqs: number[]) =>
  seqs.every((s, i) => i === 0 || s === (seqs[i - 1] as number) + 1);
