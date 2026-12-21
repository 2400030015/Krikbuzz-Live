/**
 * Official fan-out scenario (plan §16.4): N independent WebSocket clients connect at once
 * with since=startSeq and stay connected for ≥ BALLS consecutive committed deliveries.
 * The expected set comes from PostgreSQL (GET /balls), never from client observations.
 *
 *   tsx tools/loadtest/ws-fanout.ts --base https://host --clients 50 --balls 100 --report out.json
 *
 * Exit code 0 only when missing = duplicates = out-of-order = 0 and max end-to-end < 1,000 ms.
 */
import type WebSocket from 'ws';
import {
  authoritativeSeqs,
  clockOffset,
  lastSeq,
  openSocket,
  parseArgs,
  percentiles,
  sleep,
  waitForSeq,
  writeReport,
  wsUrl,
} from './lib.js';

interface ClientStats {
  seen: Map<number, number>;
  duplicates: number;
  outOfOrder: number;
  last: number;
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  const clock = await clockOffset(a.base);
  const startSeq = await lastSeq(a.base, a.match);
  const endSeq = startSeq + a.balls;

  const stats: ClientStats[] = [];
  const commitToReceive: number[] = [];
  const commitToBroadcast: number[] = [];
  const broadcastToReceive: number[] = [];
  let liveFrom = Number.POSITIVE_INFINITY;

  const sockets: WebSocket[] = await Promise.all(
    Array.from({ length: a.clients }, () => {
      const s: ClientStats = { seen: new Map(), duplicates: 0, outOfOrder: 0, last: startSeq };
      stats.push(s);
      return openSocket(wsUrl(a.base, a.match, startSeq), (m, receivedAt) => {
        const seq = m.seq as number;
        if (s.seen.has(seq)) s.duplicates++;
        else s.seen.set(seq, receivedAt);
        if (seq <= s.last) s.outOfOrder++;
        s.last = Math.max(s.last, seq);
        // Latency is measured for balls committed after every client was connected;
        // earlier ones are replay (counted for completeness, not for latency).
        if (
          seq > liveFrom &&
          seq <= endSeq &&
          m.committedAt !== undefined &&
          m.broadcastAt !== undefined
        ) {
          const recvServer = receivedAt + clock.offsetMs;
          const committed = Date.parse(m.committedAt);
          const broadcast = Date.parse(m.broadcastAt);
          commitToReceive.push(recvServer - committed);
          commitToBroadcast.push(broadcast - committed);
          broadcastToReceive.push(recvServer - broadcast);
        }
      });
    }),
  );
  liveFrom = await lastSeq(a.base, a.match);
  const connectedAt = new Date().toISOString();

  await waitForSeq(a.base, a.match, endSeq, a.timeoutMs);
  await sleep(2000); // delivery grace for the last ball
  for (const ws of sockets) ws.close();

  const expected = await authoritativeSeqs(a.base, a.match, startSeq, endSeq);
  let missing = 0;
  const missingSample: { client: number; seq: number }[] = [];
  stats.forEach((s, i) => {
    for (const seq of expected) {
      if (!s.seen.has(seq)) {
        missing++;
        if (missingSample.length < 20) missingSample.push({ client: i, seq });
      }
    }
  });
  const duplicates = stats.reduce((n, s) => n + s.duplicates, 0);
  const outOfOrder = stats.reduce((n, s) => n + s.outOfOrder, 0);
  const e2e = percentiles(commitToReceive);
  const contiguous =
    expected.length === endSeq - startSeq && expected.every((s, i) => s === startSeq + i + 1);
  const pass =
    missing === 0 &&
    duplicates === 0 &&
    outOfOrder === 0 &&
    contiguous &&
    e2e.count > 0 &&
    e2e.max < 1000;

  writeReport(a.report, {
    scenario: 'ws-fanout',
    base: a.base,
    match: a.match,
    clients: a.clients,
    startSeq,
    endSeq,
    liveFrom,
    connectedAt,
    finishedAt: new Date().toISOString(),
    clock,
    authoritativeBalls: expected.length,
    authoritativeContiguous: contiguous,
    expectedObservations: expected.length * a.clients,
    observed: stats.reduce(
      (n, s) => n + [...s.seen.keys()].filter((q) => q > startSeq && q <= endSeq).length,
      0,
    ),
    missing,
    missingSample,
    duplicates,
    outOfOrder,
    latencyMs: {
      commitToReceive: e2e,
      commitToBroadcast: percentiles(commitToBroadcast),
      broadcastToReceive: percentiles(broadcastToReceive),
    },
    acceptance: { missing: 0, duplicates: 0, outOfOrder: 0, maxEndToEndMs: '< 1000' },
    pass,
  });
  process.exit(pass ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(2);
});
