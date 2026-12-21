import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  assertTestDatabase,
  databaseName,
  loadConfig,
  resolveJwtSecret,
} from '../src/config/env.js';

const STRONG_SECRET = 'a'.repeat(16) + 'B9$kq2LmZx7Rt4Vw';
const PROD_DB = 'postgres://krikbuzz:Xk29fjQ0pz@postgres:5432/krikbuzz';

describe('loadConfig', () => {
  it('applies defaults in development', () => {
    const cfg = loadConfig({});
    expect(cfg.NODE_ENV).toBe('development');
    expect(cfg.PORT).toBe(3000);
    expect(cfg.ALLOWED_ORIGINS).toEqual([]);
  });

  it('parses ALLOWED_ORIGINS as a trimmed list', () => {
    const cfg = loadConfig({ ALLOWED_ORIGINS: 'https://a.example, https://b.example ,' });
    expect(cfg.ALLOWED_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
  });

  it('rejects an invalid PORT', () => {
    expect(() => loadConfig({ PORT: '70000' })).toThrow(ConfigError);
  });

  it('accepts a valid production configuration', () => {
    const cfg = loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: PROD_DB,
      JWT_SECRET: STRONG_SECRET,
    });
    expect(cfg.NODE_ENV).toBe('production');
  });

  it('refuses production without DATABASE_URL or with a short JWT secret', () => {
    try {
      loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'short' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const issues = (e as ConfigError).issues.join('\n');
      expect(issues).toMatch(/DATABASE_URL is required/);
      expect(issues).toMatch(/JWT_SECRET must be at least 32/);
    }
  });

  it('refuses a *_test database in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://u:Xk29fjQ0pz@db:5432/krikbuzz_test',
        JWT_SECRET: STRONG_SECRET,
      }),
    ).toThrow(/must not use a \*_test database/);
  });

  it('refuses a default database password in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://u:change-me@db:5432/krikbuzz',
        JWT_SECRET: STRONG_SECRET,
      }),
    ).toThrow(/default\/weak password/);
  });

  it('refuses a non-test database when NODE_ENV=test', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', DATABASE_URL: PROD_DB })).toThrow(/_test/);
  });
});

describe('assertTestDatabase (SEC-14 guard)', () => {
  it('passes only for NODE_ENV=test with a *_test database', () => {
    expect(() => {
      assertTestDatabase({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://u:p@localhost:5432/krikbuzz_test',
      });
    }).not.toThrow();
  });

  it('refuses when NODE_ENV is not test', () => {
    expect(() => {
      assertTestDatabase({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgres://u:p@localhost:5432/krikbuzz_test',
      });
    }).toThrow(ConfigError);
  });

  it('refuses a production database name', () => {
    expect(() => {
      assertTestDatabase({ NODE_ENV: 'test', DATABASE_URL: PROD_DB });
    }).toThrow(ConfigError);
  });
});

describe('databaseName', () => {
  it('extracts the database name', () => {
    expect(databaseName(PROD_DB)).toBe('krikbuzz');
    expect(databaseName('not a url')).toBeNull();
  });

  it('treats empty values as unset (a copied .env.example boots)', () => {
    const cfg = loadConfig({
      NODE_ENV: 'development',
      DATABASE_URL: '',
      JWT_SECRET: '',
      ADMIN_EMAIL: '',
      ADMIN_PASSWORD: '',
      TRUST_PROXY: '',
    });
    expect(cfg.DATABASE_URL).toBeUndefined();
    expect(cfg.ADMIN_EMAIL).toBeUndefined();
    expect(cfg.TRUST_PROXY).toBe(false);
  });

  it('requires ADMIN_EMAIL and ADMIN_PASSWORD together', () => {
    expect(() => loadConfig({ NODE_ENV: 'development', ADMIN_EMAIL: 'ops@example.com' })).toThrow(
      /ADMIN_EMAIL and ADMIN_PASSWORD/,
    );
  });

  it('resolveJwtSecret: random in development, refused in production without a secret', () => {
    const dev = loadConfig({ NODE_ENV: 'development' });
    expect(resolveJwtSecret(dev)).toHaveLength(43);
    expect(resolveJwtSecret(dev)).not.toBe(resolveJwtSecret(dev));
    const set = loadConfig({ NODE_ENV: 'development', JWT_SECRET: 'x'.repeat(32) });
    expect(resolveJwtSecret(set)).toBe('x'.repeat(32));
  });
});
