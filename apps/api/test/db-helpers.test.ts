import { describe, expect, it } from 'vitest';
import { parseSafeInt8 } from '../src/db/client.js';
import { RETRYABLE_SQLSTATES, sqlState } from '../src/db/tx.js';
import { MIGRATIONS_FOLDER } from '../src/db/migrate.js';
import { existsSync } from 'node:fs';
import { SEED_TEAMS } from '../src/db/seed/data.js';

describe('parseSafeInt8', () => {
  it('parses safe integers', () => {
    expect(parseSafeInt8('0')).toBe(0);
    expect(parseSafeInt8('4182')).toBe(4182);
    expect(parseSafeInt8('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('throws beyond the safe range', () => {
    expect(() => parseSafeInt8('9007199254740992')).toThrow(RangeError);
  });
});

describe('sqlState', () => {
  it('finds the SQLSTATE on the error or its cause chain', () => {
    expect(sqlState({ code: '40001' })).toBe('40001');
    expect(sqlState(new Error('wrapped', { cause: { code: '40P01' } }))).toBe('40P01');
    expect(sqlState(new Error('plain'))).toBeUndefined();
  });

  it('treats only serialization failures and deadlocks as retryable', () => {
    expect([...RETRYABLE_SQLSTATES].sort()).toEqual(['40001', '40P01']);
  });
});

describe('migrations folder', () => {
  it('resolves to apps/api/drizzle with a journal', () => {
    expect(existsSync(`${MIGRATIONS_FOLDER}/meta/_journal.json`)).toBe(true);
  });
});

describe('seed data', () => {
  it('has 4 fictional teams of 11 with unique codes and at least 5 bowlers each', () => {
    expect(SEED_TEAMS).toHaveLength(4);
    expect(new Set(SEED_TEAMS.map((t) => t.shortCode)).size).toBe(4);
    for (const team of SEED_TEAMS) {
      expect(team.players).toHaveLength(11);
      expect(team.players.filter((p) => p.bowlSkill > 0).length).toBeGreaterThanOrEqual(5);
      expect(team.players.filter((p) => p.role === 'wk')).toHaveLength(1);
    }
  });
});
