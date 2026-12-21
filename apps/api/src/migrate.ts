import { loadConfig } from './config/env.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';

const config = loadConfig();
if (config.DATABASE_URL === undefined) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const { pool, close } = createDb(config.DATABASE_URL, { max: 1 });
try {
  await runMigrations(pool);
  console.log('migrations applied');
} finally {
  await close();
}
