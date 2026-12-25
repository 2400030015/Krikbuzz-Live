import { z } from 'zod';
import type { NonBallEvent } from '@krikbuzz/shared';
import type pg from 'pg';
import type { AiGateway } from '../ai/gateway.js';
import { loadFacts, type BallFactsSource } from './facts.js';
import { eligible, render, selectByRule } from './templates.js';

interface Log {
  warn(o: object, m?: string): void;
}

export interface CommentaryWorkerOptions {
  pool: pg.Pool;
  gateway: AiGateway;
  instanceId: string;
  log: Log;
  /** Streams with at least one person connected; the AI is only called for these. */
  watchedStreams: () => string[];
  publish: (publicId: string, ev: NonBallEvent) => void;
  /** Every ball has its line within this time of its commit. */
  deadlineMs: number;
  maxBatch: number;
  /** 'key': the AI is asked about wickets, fours and sixes only, for a small quota. */
  aiBalls: 'key' | 'all';
  pollMs?: number;
}

interface Job {
  id: number;
  token: string;
  ballId: number;
  ageMs: number;
}

interface Written extends BallFactsSource {
  job: Job;
  text: string;
  templateId: string;
  source: 'ai' | 'fallback';
  model: string | null;
  latencyMs: number | null;
}

const LEASE_SECONDS = 15;
/** Time kept back for saving and sending a line. */
const SAVE_MS = 500;
const FALLBACK_BATCH = 100;
/** Older lines are saved but not sent: nobody is waiting for them. */
const PUBLISH_MAX_AGE_MS = 60_000;
const MAX_ATTEMPTS = 5;

const ChoiceSchema = z.object({
  items: z.array(z.object({ seq: z.number(), templateId: z.string(), clauseId: z.string() })),
});

const SYSTEM = `You choose cricket commentary for a live score page. You never write text.
For every ball pick the templateId from its "lines" that suits the moment best, and a clauseId
from its "clauses" when the extra sentence adds something worth knowing, otherwise "none".
Prefer the most dramatic true fact: a match or innings ending, a milestone, wickets close
together, a tight chase. Avoid any templateId listed in "recentlyUsed" when another fits.
Use only ids listed for that same ball. Return exactly one item per ball, with its seq.`;

/**
 * Commentary jobs from the outbox (plan §12.3, §12.7). Two independent paths:
 * - the rule-based path answers at once whenever the AI cannot or should not be used;
 * - the AI path has one request in flight and only takes balls it can still answer in time.
 * Neither touches the transaction that commits a ball, so commentary can never delay one.
 */
export class CommentaryWorker {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private ruleRun: Promise<void> | null = null;
  private aiRun: Promise<void> | null = null;
  private readonly abort = new AbortController();
  private readonly recent: string[] = [];

  constructor(private readonly o: CommentaryWorkerOptions) {}

  start(): void {
    this.timer = setInterval(() => {
      this.tick();
    }, this.o.pollMs ?? 250);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.abort.abort(); // a waiting ball gets its ready-made line before we exit
    await Promise.all([this.ruleRun, this.aiRun]);
  }

  /** Starts whichever path is idle. */
  tick(): void {
    if (this.stopped) return;
    const guard = (work: Promise<void>) =>
      work.catch((err: unknown) => {
        this.o.log.warn({ err }, 'commentary failed; the lease will expire and be retried');
      });
    const watched = this.o.gateway.available('commentary') ? this.o.watchedStreams() : [];
    const maxAgeMs = this.o.deadlineMs - this.o.gateway.expectedLatencyMs('commentary') - SAVE_MS;
    this.ruleRun ??= guard(this.runRules(watched, maxAgeMs)).finally(() => {
      this.ruleRun = null;
    });
    if (watched.length === 0) return;
    this.aiRun ??= guard(this.runAi(watched, maxAgeMs)).finally(() => {
      this.aiRun = null;
    });
  }

  private async runRules(watched: string[], maxAgeMs: number): Promise<void> {
    const jobs = await this.claim(false, watched, maxAgeMs, FALLBACK_BATCH);
    if (jobs.length > 0) await this.finish(jobs, new Map());
  }

  private async runAi(watched: string[], maxAgeMs: number): Promise<void> {
    const jobs = await this.claim(true, watched, maxAgeMs, this.o.maxBatch);
    if (jobs.length === 0) return;
    const facts = await loadFacts(
      this.o.pool,
      jobs.map((j) => j.ballId),
    );
    const balls = [...facts.values()].map(({ facts: f }) => ({ f, ...eligible(f) }));
    const age = Math.max(...jobs.map((j) => j.ageMs));
    const claimedAt = Date.now();
    const r = await this.o.gateway.run('commentary', {
      system: SYSTEM,
      user: JSON.stringify({
        recentlyUsed: this.recent,
        balls: balls.map(({ f, lines, clauses }) => ({
          seq: f.seq,
          innings: f.innings,
          score: `${f.battingShort} ${String(f.score.runs)}/${String(f.score.wickets)}`,
          ballsLeft: f.ballsLeft,
          required: f.required,
          lines: Object.fromEntries(lines.map((l) => [l.id, l.text])),
          clauses: Object.fromEntries(clauses.map((c) => [c.id, c.text])),
        })),
      }),
      schema: ChoiceSchema,
      maxOutputTokens: 80 * jobs.length + 40,
      temperature: 0.7,
      deadlineMs: this.o.deadlineMs - SAVE_MS - age,
      signal: this.abort.signal,
    });
    const chosen = new Map<number, { text: string; templateId: string }>();
    if (r.ok) {
      for (const { f } of balls) {
        const pick = r.data.items.find((i) => i.seq === f.seq);
        if (pick === undefined) continue;
        const clause = pick.clauseId === 'none' || pick.clauseId === '' ? null : pick.clauseId;
        const line = render(f, pick.templateId, clause);
        if (line === null) continue; // not allowed for this ball: the rules choose instead
        chosen.set(f.seq, line);
        this.recent.push(pick.templateId);
        if (this.recent.length > 6) this.recent.shift();
      }
    }
    const waited = Date.now() - claimedAt;
    await this.finish(
      jobs.map((j) => ({ ...j, ageMs: j.ageMs + waited })),
      chosen,
      r.ok ? { model: r.model, latencyMs: r.latencyMs } : null,
      facts,
    );
  }

  /**
   * Leases jobs for one path. The AI path takes young (key) balls of watched streams, the rule path
   * takes exactly the others, so together they cover every job and never share one.
   */
  private async claim(
    forAi: boolean,
    watched: string[],
    maxAgeMs: number,
    limit: number,
  ): Promise<Job[]> {
    const r = await this.o.pool.query<{
      id: number;
      lease_token: string;
      ball_id: number;
      age_ms: number;
    }>(
      `UPDATE outbox_events o
          SET status = 'leased', leased_by = $1, lease_token = gen_random_uuid(),
              lease_until = now() + make_interval(secs => $2), attempts = o.attempts + 1
        WHERE o.id IN (
          SELECT id FROM outbox_events
           WHERE type = 'commentary' AND status IN ('pending', 'leased')
             AND (status = 'pending' OR lease_until < now())
             AND (payload->>'streamId' = ANY($3::text[])
                  AND created_at > now() - make_interval(secs => $4)
                  AND ($7 OR EXISTS (SELECT 1 FROM balls b
                                      WHERE b.id = (payload->>'ballId')::bigint
                                        AND (b.is_wicket OR b.runs_bat >= 4)))) = $5
           ORDER BY available_at DESC LIMIT $6 -- served by outbox_claimable_idx
           FOR UPDATE SKIP LOCKED)
       RETURNING o.id, o.lease_token, (o.payload->>'ballId')::bigint AS ball_id,
                 (extract(epoch FROM clock_timestamp() - o.created_at) * 1000)::float8 AS age_ms`,
      [
        this.o.instanceId,
        LEASE_SECONDS,
        watched,
        maxAgeMs / 1000,
        forAi,
        limit,
        this.o.aiBalls === 'all',
      ],
    );
    return r.rows.map((row) => ({
      id: row.id,
      token: row.lease_token,
      ballId: row.ball_id,
      ageMs: row.age_ms,
    }));
  }

  private async finish(
    jobs: Job[],
    chosen: Map<number, { text: string; templateId: string }>,
    ai: { model: string; latencyMs: number } | null = null,
    known?: Map<number, BallFactsSource>,
  ): Promise<void> {
    const facts =
      known ??
      (await loadFacts(
        this.o.pool,
        jobs.map((j) => j.ballId),
      ));
    const written: Written[] = [];
    for (const job of jobs) {
      const src = facts.get(job.ballId);
      try {
        if (src === undefined) throw new Error('ball not found');
        const pick = chosen.get(src.facts.seq);
        written.push({
          ...src,
          job,
          ...(pick ?? selectByRule(src.facts)),
          source: pick === undefined ? 'fallback' : 'ai',
          model: pick === undefined ? null : (ai?.model ?? null),
          latencyMs: pick === undefined ? null : (ai?.latencyMs ?? null),
        });
      } catch (err) {
        await this.giveBack(job, err);
      }
    }
    const saved = await this.save(written);
    for (const w of written) {
      if (!saved.has(w.ballId) || w.job.ageMs > PUBLISH_MAX_AGE_MS) continue;
      this.o.publish(w.matchId, {
        type: 'commentary',
        id: `c:${String(w.facts.seq)}`,
        matchId: w.matchId,
        ballSeq: w.facts.seq,
        text: w.text,
        source: w.source,
      });
    }
  }

  /** Saves lines whose lease is still ours, once per ball. Returns the ball ids saved. */
  private async save(rows: Written[]): Promise<Set<number>> {
    if (rows.length === 0) return new Set();
    const r = await this.o.pool.query<{ ball_id: number }>(
      `WITH input AS (
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
           job_id bigint, token uuid, ball_id bigint, stream_id uuid, seq bigint, text text,
           template_id text, source text, facts jsonb, model text, latency_ms int)
       ), done AS (
         UPDATE outbox_events o
            SET status = 'done', leased_by = NULL, lease_token = NULL, lease_until = NULL
           FROM input i
          WHERE o.id = i.job_id AND o.lease_token = i.token AND o.status = 'leased'
         RETURNING o.id, o.attempts
       )
       INSERT INTO ai_commentary
         (ball_id, stream_id, seq, text, template_id, source, facts, model, latency_ms, attempts)
       SELECT i.ball_id, i.stream_id, i.seq, i.text, i.template_id, i.source, i.facts, i.model,
              i.latency_ms, d.attempts
         FROM input i JOIN done d ON d.id = i.job_id
       ON CONFLICT DO NOTHING
       RETURNING ball_id`,
      [
        JSON.stringify(
          rows.map((w) => ({
            job_id: w.job.id,
            token: w.job.token,
            ball_id: w.ballId,
            stream_id: w.streamId,
            seq: w.facts.seq,
            text: w.text,
            template_id: w.templateId,
            source: w.source,
            facts: w.facts,
            model: w.model,
            latency_ms: w.latencyMs === null ? null : Math.round(w.latencyMs),
          })),
        ),
      ],
    );
    return new Set(r.rows.map((x) => x.ball_id));
  }

  /** One bad job must not stop the others: retried a few times, then set aside as dead. */
  private async giveBack(job: Job, err: unknown): Promise<void> {
    this.o.log.warn({ err, ballId: job.ballId }, 'no commentary line for this ball');
    await this.o.pool.query(
      `UPDATE outbox_events
          SET status = CASE WHEN attempts >= $3 THEN 'dead' ELSE 'pending' END,
              leased_by = NULL, lease_token = NULL, lease_until = NULL, last_error = $4
        WHERE id = $1 AND lease_token = $2`,
      [job.id, job.token, MAX_ATTEMPTS, String(err).slice(0, 500)],
    );
  }
}
