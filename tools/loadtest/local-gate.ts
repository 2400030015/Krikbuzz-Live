/**
 * Phase 5 gate run (plan §19 P5): starts the built API against a local PostgreSQL with the
 * simulator on, runs the 50-client fan-out and the reconnect chaos, then stops the server.
 *
 *   tsx tools/loadtest/local-gate.ts [--tick-ms 500] [--balls 100]
 *
 * DATABASE_URL defaults to the local test database (it is migrated and seeded here).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { sleep } from './lib.js';

const argv = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? (argv[i + 1] ?? def) : def;
};
const root = resolve(import.meta.dirname, '../..');
const api = resolve(root, 'apps/api/dist');
const port = opt('port', '3997');
const base = `http://127.0.0.1:${port}`;
const tick = opt('tick-ms', '500');
const balls = opt('balls', '100');
const clients = opt('clients', '50');
const env = {
  ...process.env,
  NODE_ENV: 'development',
  DATABASE_URL:
    process.env.TEST_DATABASE_URL ??
    'postgres://krikbuzz:krikbuzz_local_only@localhost:5433/krikbuzz_test',
  RUN_SIMULATOR: 'true',
  SIM_TICK_MS: tick,
  HOST: '127.0.0.1',
  PORT: port,
  LOG_LEVEL: 'warn',
  WS_MAX_CONN_PER_IP: '1000',
  JWT_SECRET: 'local-gate-secret-0123456789abcdefghijkl',
};

function run(script: string): void {
  const r = spawnSync(process.execPath, [resolve(api, script)], { env, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${script} failed`);
}

function harness(name: string, report: string): number {
  const r = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      resolve(import.meta.dirname, name),
      '--base',
      base,
      '--clients',
      clients,
      '--balls',
      balls,
      '--report',
      report,
    ],
    { env, stdio: 'inherit' },
  );
  return r.status ?? 1;
}

async function waitReady(): Promise<void> {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    try {
      const r = (await (await fetch(`${base}/api/ready`)).json()) as {
        checks?: { leader?: boolean };
      };
      if (r.checks?.leader === true) return;
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  throw new Error('server did not become ready with a simulator leader');
}

let server: ChildProcess | null = null;
let code = 1;
try {
  run('migrate.js');
  run('seed.js');
  server = spawn(process.execPath, [resolve(api, 'server.js')], { env, stdio: 'inherit' });
  await waitReady();
  const reports = resolve(root, 'reports/loadtest');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fanout = harness('ws-fanout.ts', resolve(reports, `fanout-${stamp}.json`));
  const chaos = harness('reconnect-chaos.ts', resolve(reports, `chaos-${stamp}.json`));
  console.log(
    `local gate: fan-out ${fanout === 0 ? 'PASS' : 'FAIL'}, chaos ${chaos === 0 ? 'PASS' : 'FAIL'} (tick ${tick} ms)`,
  );
  code = fanout === 0 && chaos === 0 ? 0 : 1;
} catch (err) {
  console.error(err);
} finally {
  server?.kill('SIGTERM');
  await sleep(500);
}
process.exit(code);
