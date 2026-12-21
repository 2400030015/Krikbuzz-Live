/**
 * Reconnect chaos (plan §16.4): every 5 s, 10% of clients drop abruptly and reconnect after
 * 0–3 s with since=<last contiguous seq>. Every client must end with every authoritative
 * seq exactly once, and each connection must deliver strictly +1 from its since.
 *
 *   tsx tools/loadtest/reconnect-chaos.ts --base http://127.0.0.1:3000 --clients 50 --balls 100
 */
import type WebSocket from 'ws';
import {
  authoritativeSeqs,
  lastSeq,
  openSocket,
  parseArgs,
  sleep,
  waitForSeq,
  writeReport,
  wsUrl,
} from './lib.js';

interface ChaosClient {
  ws: WebSocket | null;
  seen: Set<number>;
  last: number;
  duplicates: number;
  orderViolations: number;
  reconnects: number;
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  const startSeq = await lastSeq(a.base, a.match);
  const endSeq = startSeq + a.balls;
  const clients: ChaosClient[] = Array.from({ length: a.clients }, () => ({
    ws: null,
    seen: new Set<number>(),
    last: startSeq,
    duplicates: 0,
    orderViolations: 0,
    reconnects: 0,
  }));

  const open = async (c: ChaosClient): Promise<void> => {
    let expectNext = c.last + 1;
    c.ws = await openSocket(wsUrl(a.base, a.match, c.last), (m) => {
      const seq = m.seq as number;
      if (c.seen.has(seq)) c.duplicates++;
      if (seq !== expectNext) c.orderViolations++;
      expectNext = seq + 1;
      c.seen.add(seq);
      c.last = Math.max(c.last, seq);
    });
  };
  await Promise.all(clients.map(open));

  let rounds = 0;
  const state = { stop: false };
  const stopped = () => state.stop;
  const pending: Promise<void>[] = [];
  const chaos = (async () => {
    while (!state.stop) {
      await sleep(5000);
      if (stopped()) break;
      rounds++;
      const victims = [...clients]
        .sort(() => Math.random() - 0.5)
        .slice(0, Math.max(1, Math.round(a.clients * 0.1)));
      for (const v of victims) {
        if (v.ws === null) continue;
        v.ws.terminate();
        v.ws = null;
        v.reconnects++;
        pending.push(sleep(Math.random() * 3000).then(() => open(v)));
      }
    }
  })();

  await waitForSeq(a.base, a.match, endSeq, a.timeoutMs);
  state.stop = true;
  await chaos;
  await Promise.all(pending);
  // Let reconnected clients finish their replay up to endSeq.
  const until = Date.now() + 15_000;
  while (clients.some((c) => c.last < endSeq) && Date.now() < until) await sleep(100);
  for (const c of clients) c.ws?.close();

  const expected = await authoritativeSeqs(a.base, a.match, startSeq, endSeq);
  let missing = 0;
  for (const c of clients) for (const s of expected) if (!c.seen.has(s)) missing++;
  const duplicates = clients.reduce((n, c) => n + c.duplicates, 0);
  const orderViolations = clients.reduce((n, c) => n + c.orderViolations, 0);
  const reconnects = clients.reduce((n, c) => n + c.reconnects, 0);
  const pass = missing === 0 && duplicates === 0 && orderViolations === 0 && reconnects > 0;
  writeReport(a.report, {
    scenario: 'reconnect-chaos',
    base: a.base,
    match: a.match,
    clients: a.clients,
    startSeq,
    endSeq,
    chaosRounds: rounds,
    reconnects,
    authoritativeBalls: expected.length,
    missing,
    duplicates,
    orderViolations,
    acceptance: { missing: 0, duplicates: 0, orderViolations: 0 },
    pass,
  });
  process.exit(pass ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(2);
});
