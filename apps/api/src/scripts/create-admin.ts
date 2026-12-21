// Usage: printf '%s' "$PASSWORD" | node dist/scripts/create-admin.js --email a@b.c [--name Admin] --password-stdin
import { parseArgs } from 'node:util';
import { createAdmin } from '../modules/auth/admin.js';
import { openCliDb, readStdinLine } from './cli-util.js';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string', default: 'Admin' },
    'password-stdin': { type: 'boolean', default: false },
  },
});
if (values.email === undefined || !values['password-stdin']) {
  console.error('usage: create-admin --email <email> [--name <name>] --password-stdin');
  process.exit(64);
}
const password = await readStdinLine();
const { pool, close } = openCliDb();
try {
  const r = await createAdmin(pool, { email: values.email, name: values.name, password });
  if (r.status === 'refused_existing_fan') {
    console.error(
      'refused: this email belongs to an existing fan; use promote-admin --confirm to elevate it explicitly',
    );
    process.exitCode = 2;
  } else {
    console.log(
      r.status === 'created'
        ? `admin created (${r.userId})`
        : 'admin already exists; nothing changed',
    );
  }
} finally {
  await close();
}
