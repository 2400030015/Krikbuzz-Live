import { sendNotification, WebPushError } from 'web-push';
import { MAX_LEGAL_BALLS, formatOvers } from '@krikbuzz/shared';
import type pg from 'pg';
import { loadFacts } from '../commentary/facts.js';
import type { CommittedDelivery } from '../sim/commit.js';

/** Alerts stop by themselves: the demo match never ends, and nobody wants it all night. */
export const PUSH_HOURS = 3;
const AT_ONCE = 20;
const MAX_FAILURES = 5;
const TIMEOUT_MS = 5_000;
/** A phone that was off gets nothing older than this. */
const TTL_SECONDS = 120;

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
/** Sends one message; resolves to the push service's HTTP status. */
export type PushTransport = (to: PushTarget, payload: string) => Promise<number>;

export function webPushTransport(vapid: {
  subject: string;
  publicKey: string;
  privateKey: string;
}): PushTransport {
  return async (to, payload) => {
    try {
      const r = await sendNotification(to, payload, {
        vapidDetails: vapid,
        TTL: TTL_SECONDS,
        urgency: 'high',
        topic: 'wicket', // an undelivered alert is replaced by the next one
        timeout: TIMEOUT_MS,
      });
      return r.statusCode;
    } catch (err) {
      if (err instanceof WebPushError) return err.statusCode;
      throw err;
    }
  };
}

const OUT = {
  bowled: 'bowled',
  caught: 'caught',
  lbw: 'lbw',
  run_out: 'run out',
  stumped: 'stumped',
} as const;

/** The alert for this ball, or null when it was not a wicket. All from the stored ball. */
export async function wicketAlert(pool: pg.Pool, ballId: number): Promise<string | null> {
  const f = (await loadFacts(pool, [ballId])).get(ballId)?.facts;
  if (f?.playerOut === null || f === undefined || !(f.event in OUT)) return null;
  const overs = formatOvers(MAX_LEGAL_BALLS - f.ballsLeft);
  const chase = f.required !== null && f.end === null ? ` Need ${String(f.required)} to win.` : '';
  return JSON.stringify({
    title: `Wicket! ${f.playerOut} ${OUT[f.event as keyof typeof OUT]}`,
    body: `${f.battingShort} ${String(f.score.runs)}/${String(f.score.wickets)} after ${overs} overs.${chase}`,
  });
}

/** Tells everyone who asked about a wicket. Runs after the commit and never affects a ball. */
export async function sendWicketAlerts(
  pool: pg.Pool,
  transport: PushTransport,
  d: CommittedDelivery,
): Promise<{ sent: number; removed: number }> {
  const payload = await wicketAlert(pool, d.ballId);
  if (payload === null) return { sent: 0, removed: 0 };
  const subs = await pool.query<{ id: string; endpoint: string; p256dh: string; auth: string }>(
    `SELECT id, endpoint, p256dh, auth FROM push_subscriptions
      WHERE created_at > now() - make_interval(hours => $1) ORDER BY created_at DESC LIMIT 5000`,
    [PUSH_HOURS],
  );
  const queue = [...subs.rows];
  const gone: string[] = [];
  const failed: string[] = [];
  let sent = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
      for (let s = queue.pop(); s !== undefined; s = queue.pop()) {
        const { id, endpoint, p256dh, auth } = s;
        const status = await transport({ endpoint, keys: { p256dh, auth } }, payload).catch(
          () => 0,
        );
        if (status >= 200 && status < 300) sent++;
        else if (status === 404 || status === 410) gone.push(id);
        else failed.push(id);
      }
    }),
  );
  if (failed.length > 0) {
    await pool.query(
      'UPDATE push_subscriptions SET failure_count = failure_count + 1 WHERE id = ANY($1::uuid[])',
      [failed],
    );
  }
  const removed = await pool.query(
    'DELETE FROM push_subscriptions WHERE id = ANY($1::uuid[]) OR failure_count >= $2',
    [gone, MAX_FAILURES],
  );
  return { sent, removed: removed.rowCount ?? 0 };
}
