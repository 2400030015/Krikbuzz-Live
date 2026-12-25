import { buildApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDb } from './db/client.js';
import { createAdmin } from './modules/auth/admin.js';
import { purgeRateLimitEvents } from './lib/rate-limit.js';
import { CommentaryWorker } from './modules/commentary/worker.js';
import { Simulator } from './modules/sim/simulator.js';

const config = loadConfig();
if (config.DATABASE_URL === undefined) {
  console.error('DATABASE_URL is required to start the API');
  process.exit(1);
}
const db = createDb(config.DATABASE_URL);
const app = buildApp({ config, db });

// One-time admin provisioning (plan §14): creates a NEW admin only; never elevates a fan.
if (config.ADMIN_EMAIL !== undefined && config.ADMIN_PASSWORD !== undefined) {
  const r = await createAdmin(db.pool, {
    email: config.ADMIN_EMAIL,
    password: config.ADMIN_PASSWORD,
    name: config.ADMIN_NAME,
  });
  if (r.status === 'refused_existing_fan') {
    app.log.error(
      'ADMIN_EMAIL belongs to an existing fan; not elevated (use promote-admin --confirm)',
    );
  } else {
    app.log.info({ status: r.status }, 'admin provisioning');
  }
}

// The leader-elected simulator (plan §7.3): every instance may run one; only the lock holder ticks.
let simulator: Simulator | null = null;
if (config.RUN_SIMULATOR) {
  const stream = await db.pool.query<{ id: string }>(
    'SELECT id FROM match_streams WHERE public_id = $1',
    [config.STREAM_PUBLIC_ID],
  );
  const streamId = stream.rows[0]?.id;
  if (streamId === undefined) {
    app.log.error(
      { stream: config.STREAM_PUBLIC_ID },
      'stream not found; run db:seed. Simulator not started',
    );
  } else {
    simulator = new Simulator({
      pool: db.pool,
      connectionString: config.DATABASE_URL,
      streamId,
      tickMs: config.SIM_TICK_MS,
      log: app.log,
      onCommit: (d) => void app.hub?.publishCommitted(d),
    });
    simulator.start();
  }
}

const commentary = new CommentaryWorker({
  pool: db.pool,
  gateway: app.ai,
  instanceId: config.INSTANCE_ID,
  log: app.log,
  watchedStreams: () => app.hub?.watchedStreams() ?? [],
  publish: (publicId, ev) => app.hub?.publishEvent(publicId, ev),
  deadlineMs: config.AI_COMMENTARY_DEADLINE_MS,
  maxBatch: config.AI_COMMENTARY_MAX_BATCH,
  aiBalls: config.AI_COMMENTARY_BALLS,
});
commentary.start();
app.log.info(
  { model: config.GEMINI_API_KEY === undefined ? null : config.GEMINI_MODEL },
  'commentary worker started',
);

const purge = setInterval(() => {
  purgeRateLimitEvents(db.pool).catch((err: unknown) => {
    app.log.warn({ err }, 'rate-limit purge failed');
  });
}, 60_000);
purge.unref();

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'shutting down');
  clearInterval(purge);
  await simulator?.stop();
  await commentary.stop();
  try {
    await app.close();
    await db.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

try {
  await app.listen({ host: config.HOST, port: config.PORT });
} catch (err) {
  app.log.error({ err }, 'failed to start');
  process.exit(1);
}
