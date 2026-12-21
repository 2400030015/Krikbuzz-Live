import { loadConfig } from './config/env.js';
import { createDb } from './db/client.js';
import { seed } from './db/seed/seed.js';

const config = loadConfig();
if (config.DATABASE_URL === undefined) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const { pool, close } = createDb(config.DATABASE_URL, { max: 1 });
try {
  const result = await seed(pool);
  console.log(JSON.stringify(result));
} finally {
  await close();
}
