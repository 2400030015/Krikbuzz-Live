import { randomBytes } from 'node:crypto';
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
  JWT_TTL: z
    .string()
    .regex(/^\d+[smhd]$/)
    .default('12h'),
  /** Signup + login attempts per IP per minute (plan §14). */
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(10_000).default(10),
  /**
   * Proxy addresses whose X-Forwarded-For is trusted for client IPs: 'false' (default:
   * use the socket address), 'true', or a comma list of IPs/CIDRs (e.g. the Caddy network).
   */
  TRUST_PROXY: z
    .string()
    .default('false')
    .transform((v): boolean | string =>
      v === 'true' ? true : v === 'false' || v === '' ? false : v,
    ),
  INSTANCE_ID: z.string().min(1).max(64).default('api-1'),
  /** Run the leader-elected ball simulator on this instance (plan §7.3). */
  RUN_SIMULATOR: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Target gap between deliveries; kept under the 3 s the statement requires. */
  SIM_TICK_MS: z.coerce.number().int().min(20).max(2900).default(2500),
  STREAM_PUBLIC_ID: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .default('demo'),
  /** Built web app served same-origin (plan §4.1); unset = API only. */
  PUBLIC_DIR: z.string().min(1).optional(),
  /** WebSocket connections allowed per client IP (plan §9.1); raise for load-test origins. */
  WS_MAX_CONN_PER_IP: z.coerce.number().int().min(1).max(100_000).default(200),
  /** Bearer token for GET /api/metrics; the endpoint is 404 when unset. */
  METRICS_TOKEN: z.string().min(16).optional(),
  /** Google sign-in (Google Cloud, OAuth client of type "Web application"). Without it, no button. */
  GOOGLE_CLIENT_ID: z
    .string()
    .regex(/^[\w-]+\.apps\.googleusercontent\.com$/, 'must end in .apps.googleusercontent.com')
    .or(z.literal('').transform(() => undefined))
    .optional(),
  /** One-time admin provisioning at boot: creates a NEW admin only (plan §14). */
  ADMIN_EMAIL: z.string().optional(),
  ADMIN_PASSWORD: z.string().optional(),
  ADMIN_NAME: z.string().min(1).max(40).default('Admin'),
  /** AI (plan §12). Without a key every AI feature uses its labelled fallback. */
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z
    .string()
    .regex(/^[a-z0-9.-]{1,64}$/)
    .default('gemini-3.1-flash-lite'),
  /** The limit Google shows for the project; 15 is the free plan for this model. */
  AI_REQUESTS_PER_MINUTE: z.coerce.number().int().min(0).default(15),
  AI_DAILY_REQUEST_BUDGET: z.coerce.number().int().min(0).default(49_000),
  AI_DAILY_TOKEN_BUDGET: z.coerce.number().int().min(0).default(15_000_000),
  /** Every ball has a commentary line within this time; the statement allows 10 s. */
  AI_COMMENTARY_DEADLINE_MS: z.coerce.number().int().min(2_000).max(10_000).default(8_000),
  AI_COMMENTARY_MAX_BATCH: z.coerce.number().int().min(1).max(3).default(3),
  /** 'key' spends a free quota on wickets, fours and sixes; 'all' suits a paid plan. */
  AI_COMMENTARY_BALLS: z.enum(['key', 'all']).default('key'),
  /** How many API servers share the AI limits above; each uses an equal part. */
  API_INSTANCES: z.coerce.number().int().min(1).max(16).default(1),
  /** Wicket alerts (scripts/vapid-keys prints a pair). Without them the site hides the button. */
  VAPID_PUBLIC_KEY: z.string().min(80).optional(),
  VAPID_PRIVATE_KEY: z.string().min(40).optional(),
  VAPID_SUBJECT: z.url().default('https://github.com/2400030015/Krikbuzz-Live'),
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
  // An empty value (e.g. `ADMIN_EMAIL=` copied from .env.example) means "not set".
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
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

  if ((cfg.ADMIN_EMAIL === undefined) !== (cfg.ADMIN_PASSWORD === undefined)) {
    issues.push('ADMIN_EMAIL and ADMIN_PASSWORD must be set together');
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

/**
 * The JWT signing secret. Production requires JWT_SECRET (checked in loadConfig); in
 * development and tests a random per-process secret is used when none is configured,
 * so tokens simply stop working after a restart.
 */
export function resolveJwtSecret(
  cfg: AppConfig,
  warn: (msg: string) => void = () => undefined,
): string {
  if (cfg.JWT_SECRET !== undefined && cfg.JWT_SECRET.length >= 32) return cfg.JWT_SECRET;
  if (cfg.NODE_ENV === 'production')
    throw new ConfigError(['JWT_SECRET is required in production']);
  warn('JWT_SECRET not set (or < 32 chars): using a random per-process secret');
  return randomBytes(32).toString('base64url');
}
