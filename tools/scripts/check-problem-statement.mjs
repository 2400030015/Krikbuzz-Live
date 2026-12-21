// Fails if docs/PROBLEM_STATEMENT.md differs from the recorded SHA-256 (plan P0-T02).
// Line endings are normalised to LF so a Windows checkout cannot cause a false failure.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const text = readFileSync(`${root}docs/PROBLEM_STATEMENT.md`, 'utf8').replace(/\r\n/g, '\n');
const actual = createHash('sha256').update(text, 'utf8').digest('hex');
const expected = readFileSync(`${root}docs/PROBLEM_STATEMENT.sha256`, 'utf8')
  .trim()
  .split(/\s+/)[0];

if (actual !== expected) {
  console.error(`PROBLEM_STATEMENT.md changed.\n  expected ${expected}\n  actual   ${actual}`);
  process.exit(1);
}
console.log(`PROBLEM_STATEMENT.md unchanged (sha256 ${actual})`);
