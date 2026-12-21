import { z } from 'zod';

/**
 * Environment configuration (plan §14 "Environment isolation", §18.3).
 * Fails fast with every problem listed, never with a partial config.
 */

const KNOWN_WEAK_SECRETS = new Set(['change-me', 'changeme', 'secret', 'password', 'dev', 'test']);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url().optional(),
  REDIS_URL: z.url().optional(),
  JWT_SECRET: z.string().optional(),
  ALLOWED_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    ),
});

export type AppConfig = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n- ${issues.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

/** Database name from a postgres URL, or null when it cannot be determined. */
export function databaseName(url: string): string | null {
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
    return name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

function isTestDatabase(url: string): boolean {
  return databaseName(url)?.endsWith('_test') ?? false;
}

export function loadConfig(source: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    );
  }
  const cfg = parsed.data;
  const issues: string[] = [];

  if (cfg.NODE_ENV === 'production') {
    if (cfg.DATABASE_URL === undefined) {
      issues.push('DATABASE_URL is required in production');
    } else {
      if (isTestDatabase(cfg.DATABASE_URL)) {
        issues.push('production must not use a *_test database');
      }
      const password = safePassword(cfg.DATABASE_URL);
      if (password !== null && KNOWN_WEAK_SECRETS.has(password)) {
        issues.push('DATABASE_URL uses a default/weak password');
      }
    }
    if (cfg.JWT_SECRET === undefined || cfg.JWT_SECRET.length < 32) {
      issues.push('JWT_SECRET must be at least 32 characters in production');
    } else if (KNOWN_WEAK_SECRETS.has(cfg.JWT_SECRET.toLowerCase())) {
      issues.push('JWT_SECRET is a known default');
    }
  }

  if (cfg.NODE_ENV === 'test' && cfg.DATABASE_URL !== undefined) {
    if (!isTestDatabase(cfg.DATABASE_URL)) {
      issues.push('NODE_ENV=test requires a database whose name ends with "_test"');
    }
  }

  if (issues.length > 0) throw new ConfigError(issues);
  return cfg;
}

function safePassword(url: string): string | null {
  try {
    const p = decodeURIComponent(new URL(url).password);
    return p.length > 0 ? p.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Guard for integration-test runners (plan SEC-14): refuses to run unless
 * NODE_ENV=test AND the database name ends with "_test".
 */
export function assertTestDatabase(source: Record<string, string | undefined> = process.env): void {
  if (source.NODE_ENV !== 'test') {
    throw new ConfigError(['integration tests require NODE_ENV=test']);
  }
  const url = source.DATABASE_URL;
  if (url === undefined || !isTestDatabase(url)) {
    throw new ConfigError(['integration tests require a DATABASE_URL ending in "_test"']);
  }
}
