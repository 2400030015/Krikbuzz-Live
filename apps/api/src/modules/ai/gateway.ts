import type { LlmFailure, LlmProvider, LlmRequest, LlmResult } from './provider.js';

/**
 * What each kind of work may use of the daily budget (plan §12.1). Commentary runs all day,
 * so its share is capped and can never use up what chat moderation and Ask need.
 */
export const DAILY_SHARE = { moderation: 1, ask: 1, commentary: 0.5, summary: 0.2 } as const;
export type AiClass = keyof typeof DAILY_SHARE;

/** The same idea for one minute: a fan waiting for an answer always finds room. */
const MINUTE_SHARE = { moderation: 1, ask: 1, commentary: 0.5, summary: 0.2 } as const;
const MINUTE_MS = 60_000;
/** After "too many requests", commentary waits this long; people's requests may still try. */
const RATE_LIMITED_MS = 30_000;

const BREAKER_FAILURES = 5;
const BREAKER_OPEN_MS = 30_000;
const LATENCY_SAMPLES = 50;

interface ClassStats {
  requests: number;
  successes: number;
  failures: Partial<Record<LlmFailure, number>>;
  tokens: number;
  latencies: number[];
  lastError: string | null;
}

const p95 = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null;
};

export interface GatewayOptions {
  provider: LlmProvider;
  dailyRequests: number;
  dailyTokens: number;
  /** The provider's requests-per-minute limit for this project. */
  requestsPerMinute: number;
  now?: () => number;
}

/** The only way to the provider: daily budgets, circuit breaker and statistics in one place. */
export class AiGateway {
  private readonly stats = new Map<AiClass, ClassStats>();
  private readonly now: () => number;
  private day = '';
  private used: Record<AiClass, { requests: number; tokens: number }> = AiGateway.unused();
  private failuresInRow = 0;
  private openUntil = 0;
  private commentaryPausedUntil = 0;
  private started: { cls: AiClass; at: number }[] = [];

  constructor(private readonly o: GatewayOptions) {
    this.now = o.now ?? Date.now;
  }

  private static unused() {
    const zero = () => ({ requests: 0, tokens: 0 });
    return { moderation: zero(), ask: zero(), commentary: zero(), summary: zero() };
  }

  /** True when a call has a chance of working now; false means use the fallback at once. */
  available(cls: AiClass): boolean {
    return this.o.provider.model !== null && this.canCall(cls);
  }

  private canCall(cls: AiClass): boolean {
    if (this.now() < this.openUntil) return false;
    if (cls === 'commentary' && this.now() < this.commentaryPausedUntil) return false;
    return this.inBudget(cls) && this.inMinute(cls);
  }

  /** Expected time for one call; capped so a slow spell never stops us from trying again. */
  expectedLatencyMs(cls: AiClass): number {
    return Math.min(4_000, p95(this.stats.get(cls)?.latencies ?? []) ?? 1_500);
  }

  async run<T>(cls: AiClass, req: LlmRequest<T>): Promise<LlmResult<T>> {
    if (this.o.provider.model === null) return { ok: false, reason: 'no_key' };
    if (!this.inBudget(cls)) return this.failed(cls, 'budget');
    if (this.now() < this.openUntil) return { ok: false, reason: 'unavailable', detail: 'paused' };
    if (!this.inMinute(cls)) return this.failed(cls, 'budget', 'per minute');
    // After a pause one caller tries again; the rest wait for its result.
    if (this.failuresInRow >= BREAKER_FAILURES) this.openUntil = this.now() + req.deadlineMs;

    const s = this.statsOf(cls);
    s.requests++;
    this.used[cls].requests++;
    this.started.push({ cls, at: this.now() });
    const started = this.now();
    let r: LlmResult<T>;
    try {
      r = await this.o.provider.generateJson(req);
    } catch (err) {
      const detail = err instanceof Error ? err.name : 'error';
      r = { ok: false, reason: 'unavailable', detail };
    }
    if (!r.ok) {
      // A timeout is a latency measurement too; other failures say nothing about speed.
      if (r.reason === 'timeout') this.sample(s, this.now() - started);
      // "Too many requests" is not an outage, so it must not switch the AI off for everyone.
      if (r.reason === 'rate_limited') this.commentaryPausedUntil = this.now() + RATE_LIMITED_MS;
      else if (req.signal?.aborted !== true) this.recordFailure();
      return this.failed(cls, r.reason, r.detail);
    }
    this.failuresInRow = 0;
    this.openUntil = 0;
    s.successes++;
    s.tokens += r.tokens;
    this.used[cls].tokens += r.tokens;
    this.sample(s, r.latencyMs);
    return r;
  }

  diagnostics() {
    this.rollDay();
    return {
      model: this.o.provider.model,
      paused: this.now() < this.openUntil,
      budget: {
        day: this.day,
        requests: { used: this.total('requests'), limit: this.o.dailyRequests },
        tokens: { used: this.total('tokens'), limit: this.o.dailyTokens },
      },
      classes: Object.fromEntries(
        (Object.keys(DAILY_SHARE) as AiClass[]).map((cls) => {
          const { latencies, ...s } = this.statsOf(cls);
          return [cls, { ...s, p95LatencyMs: p95(latencies) }];
        }),
      ),
    };
  }

  private recordFailure(): void {
    this.failuresInRow++;
    if (this.failuresInRow >= BREAKER_FAILURES) this.openUntil = this.now() + BREAKER_OPEN_MS;
  }

  private failed(
    cls: AiClass,
    reason: LlmFailure,
    detail?: string,
  ): { ok: false; reason: LlmFailure; detail?: string } {
    const s = this.statsOf(cls);
    s.failures[reason] = (s.failures[reason] ?? 0) + 1;
    s.lastError = detail === undefined ? reason : `${reason}: ${detail}`;
    return { ok: false, reason, ...(detail === undefined ? {} : { detail }) };
  }

  private sample(s: ClassStats, ms: number): void {
    s.latencies.push(ms);
    if (s.latencies.length > LATENCY_SAMPLES) s.latencies.shift();
  }

  private statsOf(cls: AiClass): ClassStats {
    let s = this.stats.get(cls);
    if (s === undefined) {
      s = { requests: 0, successes: 0, failures: {}, tokens: 0, latencies: [], lastError: null };
      this.stats.set(cls, s);
    }
    return s;
  }

  private total(what: 'requests' | 'tokens'): number {
    return Object.values(this.used).reduce((n, u) => n + u[what], 0);
  }

  private inBudget(cls: AiClass): boolean {
    this.rollDay();
    const { dailyRequests, dailyTokens } = this.o;
    const share = DAILY_SHARE[cls];
    const mine = this.used[cls];
    return (
      mine.requests < dailyRequests * share &&
      mine.tokens < dailyTokens * share &&
      this.total('requests') < dailyRequests &&
      this.total('tokens') < dailyTokens
    );
  }

  private inMinute(cls: AiClass): boolean {
    const since = this.now() - MINUTE_MS;
    this.started = this.started.filter((x) => x.at > since);
    const limit = this.o.requestsPerMinute;
    const mine = this.started.filter((x) => x.cls === cls).length;
    return this.started.length < limit && mine < limit * MINUTE_SHARE[cls];
  }

  private rollDay(): void {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day === this.day) return;
    this.day = day;
    this.used = AiGateway.unused();
  }
}
