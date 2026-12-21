import { loadConfig } from '../config/env.js';
import { createDb, type DbHandle } from '../db/client.js';

export function openCliDb(): DbHandle {
  const config = loadConfig();
  if (config.DATABASE_URL === undefined) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  return createDb(config.DATABASE_URL, { max: 1 });
}

/** Reads one line (the password) from stdin so it never appears in argv or shell history. */
export async function readStdinLine(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0] ?? '';
}
