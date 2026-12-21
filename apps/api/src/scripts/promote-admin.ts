// Usage: node dist/scripts/promote-admin.js --email a@b.c --confirm
import { parseArgs } from 'node:util';
import { promoteAdmin } from '../modules/auth/admin.js';
import { openCliDb } from './cli-util.js';

const { values } = parseArgs({
  options: { email: { type: 'string' }, confirm: { type: 'boolean', default: false } },
});
if (values.email === undefined || !values.confirm) {
  console.error('usage: promote-admin --email <email> --confirm');
  process.exit(64);
}
const { pool, close } = openCliDb();
try {
  const r = await promoteAdmin(pool, { email: values.email, confirm: values.confirm });
  console.log(r);
  if (r === 'not_found') process.exitCode = 3;
} finally {
  await close();
}
