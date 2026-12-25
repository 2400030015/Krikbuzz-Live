/**
 * Leader-elected ticker (plan §7.3). Every instance with RUN_SIMULATOR=true runs one; only
 * the holder of the stream's advisory lock ticks, and its writes are fenced by an epoch.
 */
import pg from 'pg';
import type { FastifyBaseLogger } from 'fastify';
import { commitDelivery, ensureCycle, FencingError, type CommittedDelivery } from './commit.js';

/** Advisory lock key for a stream (bigint), computed by PostgreSQL. */
export const LOCK_KEY_SQL = `hashtextextended('krikbuzz:sim:' || $1::text, 0)`;

export interface SimulatorOptions {
  pool: pg.Pool;
  /** Connection string for the dedicated lock session (not from the pool). */
  connectionString: string;
  streamId: string;
  tickMs?: number;
  electionMs?: number;
  livenessMs?: number;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
  onCommit?: (d: CommittedDelivery) => void;
}

export interface SimulatorStatus {
  leader: boolean;
  epoch: number | null;
  lockPid: number | null;
  lastCommitAt: number | null;
  /** Largest gap between consecutive commits by this leader, ms. */
  maxGapMs: number;
  lastGapMs: number | null;
  commits: number;
}

/** Ticks in flight longer than this are reported (the statement requires a ball every 3 s). */
const STALL_WARN_MS = 3000;
const RETRY_DELAYS_MS = [100, 200, 400];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Simulator {
  private readonly tickMs: number;
  private readonly electionMs: number;
  private readonly livenessMs: number;
  private running = false;
  private lockClient: pg.Client | null = null;
  private electionTimer: NodeJS.Timeout | null = null;
  private livenessTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private nextTickAt = 0;
  private ticking: Promise<void> | null = null;
  private tickStartedAt: number | null = null;
  private stallReported = false;
  private electing = false;
  readonly status: SimulatorStatus = {
    leader: false,
    epoch: null,
    lockPid: null,
    lastCommitAt: null,
    maxGapMs: 0,
    lastGapMs: null,
    commits: 0,
  };

  constructor(private readonly opts: SimulatorOptions) {
    this.tickMs = opts.tickMs ?? 2500;
    this.electionMs = opts.electionMs ?? 1000;
    this.livenessMs = opts.livenessMs ?? 2000;
  }

  /** Re-read after an await; methods keep TypeScript from narrowing across async gaps. */
  private isRunning(): boolean {
    return this.running;
  }

  /** Read through a method: the watchdog sets the flag while tick() awaits. */
  private wasStalled(): boolean {
    return this.stallReported;
  }

  private isLeader(): boolean {
    return this.status.leader;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.elect();
    this.electionTimer = setInterval(() => void this.elect(), this.electionMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.electionTimer !== null) clearInterval(this.electionTimer);
    this.electionTimer = null;
    await this.stepDown('stopped');
  }

  /** One election attempt: try the advisory lock on the dedicated session. */
  private async elect(): Promise<void> {
    if (!this.running || this.status.leader || this.electing) return;
    this.electing = true;
    try {
      if (this.lockClient === null) {
        const client = new pg.Client({
          connectionString: this.opts.connectionString,
          keepAlive: true,
          keepAliveInitialDelayMillis: 5000,
          // Without these a dead connection would block every later election.
          connectionTimeoutMillis: 3000,
          query_timeout: 3000,
        });
        client.on('error', (err) => {
          this.opts.log.warn({ err }, 'simulator lock session error');
          void this.stepDown('lock session error');
        });
        await client.connect();
        this.lockClient = client;
      }
      const r = await this.lockClient.query<{ ok: boolean; pid: number }>(
        `SELECT pg_try_advisory_lock(${LOCK_KEY_SQL}) AS ok, pg_backend_pid() AS pid`,
        [this.opts.streamId],
      );
      // stop() may have run while we awaited the lock: re-read, never trust the earlier check.
      if (r.rows[0]?.ok !== true || !this.isRunning()) return;

      // Fencing: a new epoch invalidates any previous leader's in-flight ticks.
      const e = await this.opts.pool.query<{ simulator_epoch: number }>(
        `UPDATE match_streams SET simulator_epoch = simulator_epoch + 1 WHERE id = $1
         RETURNING simulator_epoch`,
        [this.opts.streamId],
      );
      const epoch = e.rows[0]?.simulator_epoch;
      if (epoch === undefined) throw new Error(`stream ${this.opts.streamId} not found`);
      await ensureCycle(this.opts.pool, this.opts.streamId);
      Object.assign(this.status, {
        leader: true,
        epoch,
        lockPid: r.rows[0].pid,
        lastCommitAt: null,
      });
      this.opts.log.info({ epoch, streamId: this.opts.streamId }, 'simulator leadership acquired');
      this.livenessTimer = setInterval(() => void this.checkLiveness(), this.livenessMs);
      this.nextTickAt = Date.now();
      this.scheduleTick();
    } catch (err) {
      this.opts.log.warn({ err }, 'simulator election attempt failed');
      await this.stepDown('election failed');
    } finally {
      this.electing = false;
    }
  }

  /** The leader must keep proving its lock session is alive (plan §7.3 step 4). */
  private async checkLiveness(): Promise<void> {
    if (!this.status.leader || this.lockClient === null) return;
    // Watchdog: a tick in flight longer than the statement's 3 s budget is logged once,
    // so a stalled database or connection is visible rather than silent.
    const started = this.tickStartedAt;
    if (started !== null && !this.stallReported && Date.now() - started > STALL_WARN_MS) {
      this.stallReported = true;
      this.opts.log.error({ inFlightMs: Date.now() - started }, 'simulator tick stalled');
    }
    try {
      await Promise.race([
        this.lockClient.query('SELECT 1'),
        sleep(this.livenessMs).then(() => {
          throw new Error('liveness query timed out');
        }),
      ]);
    } catch (err) {
      this.opts.log.error({ err }, 'simulator lock session lost; stepping down');
      await this.stepDown('liveness failed');
    }
  }

  private scheduleTick(): void {
    if (!this.status.leader) return;
    const delay = Math.max(0, this.nextTickAt - Date.now());
    this.tickTimer = setTimeout(() => {
      this.ticking = this.tick();
    }, delay);
  }

  /** Drift-corrected: targets tickMs between transaction starts; never bursts to catch up. */
  private async tick(): Promise<void> {
    const epoch = this.status.epoch;
    if (!this.status.leader || epoch === null) return;
    this.nextTickAt = Math.max(this.nextTickAt + this.tickMs, Date.now());
    const startedAt = Date.now();
    this.tickStartedAt = startedAt;
    this.stallReported = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const d = await commitDelivery(this.opts.pool, this.opts.streamId, {
          source: 'ticker',
          epoch,
        });
        const now = d.committedAt.getTime();
        if (this.status.lastCommitAt !== null) {
          const gap = now - this.status.lastCommitAt;
          this.status.lastGapMs = gap;
          this.status.maxGapMs = Math.max(this.status.maxGapMs, gap);
        }
        this.status.lastCommitAt = now;
        this.status.commits += 1;
        this.opts.onCommit?.(d);
        break;
      } catch (err) {
        if (err instanceof FencingError) {
          this.opts.log.error({ err }, 'simulator fenced off by a newer leader; stepping down');
          await this.stepDown('fenced', true);
          return;
        }
        const delay = RETRY_DELAYS_MS[attempt];
        // A step-down may have happened during the failed attempt.
        if (delay === undefined || !this.isLeader()) {
          this.opts.log.error({ err }, 'simulator tick failed after retries');
          break;
        }
        await sleep(delay);
      }
    }
    if (this.wasStalled()) {
      this.opts.log.warn({ stalledMs: Date.now() - startedAt }, 'simulator tick recovered');
    }
    this.tickStartedAt = null;
    // A tick left over from an earlier term must not start a second chain.
    if (this.status.epoch === epoch) this.scheduleTick();
  }

  /** `fromTick`: called by the running tick itself, which must not wait for itself. */
  private async stepDown(reason: string, fromTick = false): Promise<void> {
    const wasLeader = this.status.leader;
    Object.assign(this.status, { leader: false, epoch: null, lockPid: null });
    if (this.livenessTimer !== null) clearInterval(this.livenessTimer);
    if (this.tickTimer !== null) clearTimeout(this.tickTimer);
    this.livenessTimer = null;
    this.tickTimer = null;
    const client = this.lockClient;
    this.lockClient = null;
    // Ending the session releases the advisory lock.
    if (client !== null) await client.end().catch(() => undefined);
    const inFlight = this.ticking;
    this.ticking = null;
    if (inFlight !== null && !fromTick) await inFlight.catch(() => undefined);
    if (wasLeader) this.opts.log.warn({ reason }, 'simulator stepped down');
  }
}

/** True if any session holds the stream's simulator lock (readiness "leader present"). */
export async function leaderPresent(pool: pg.Pool, streamId: string): Promise<boolean> {
  const r = await pool.query<{ held: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND objsubid = 1
          AND ((classid::bigint << 32) | objid::bigint) = ${LOCK_KEY_SQL}) AS held`,
    [streamId],
  );
  return r.rows[0]?.held === true;
}
