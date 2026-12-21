import { buildApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDb } from './db/client.js';
import { createAdmin } from './modules/auth/admin.js';
import { purgeRateLimitEvents } from './lib/rate-limit.js';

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

const purge = setInterval(() => {
  purgeRateLimitEvents(db.pool).catch((err: unknown) => {
    app.log.warn({ err }, 'rate-limit purge failed');
  });
}, 60_000);
purge.unref();

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'shutting down');
  clearInterval(purge);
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
