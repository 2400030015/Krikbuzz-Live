import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { AskBodySchema, type AskResponse } from '@krikbuzz/shared';
import { withTransaction } from '../../db/tx.js';
import { validationError } from '../../lib/errors.js';
import { enforceRateLimit } from '../../lib/rate-limit.js';
import type { AiGateway } from '../ai/gateway.js';
import { answerQuery, loadContext } from './answer.js';
import {
  ASK_SYSTEM,
  ChoiceSchema,
  fromChoice,
  questionKey,
  routeByRule,
  type AskContext,
  type Query,
} from './intents.js';

const AI_DEADLINE_MS = 5_000;
const REMEMBERED = 500;

/** Works out what is asked: the AI chooses from the list, the rules do when it cannot. */
class Understanding {
  private readonly known = new Map<string, Query>();
  constructor(private readonly ai: AiGateway) {}

  async of(
    question: string,
    ctx: AskContext,
  ): Promise<{ query: Query; source: AskResponse['source'] }> {
    // Only the meaning is remembered. Numbers are always read again.
    const key = `${ctx.matchId}:${questionKey(question)}`;
    const seen = this.known.get(key);
    if (seen !== undefined) return { query: seen, source: 'ai' };
    const r = await this.ai.run('ask', {
      system: ASK_SYSTEM,
      user: JSON.stringify({
        teams: ctx.teams.map((t) => ({ name: t.name, short: t.short, batsInInnings: t.innings })),
        players: ctx.players.map((p) => p.short),
        question,
      }),
      schema: ChoiceSchema,
      maxOutputTokens: 100,
      temperature: 0,
      deadlineMs: AI_DEADLINE_MS,
    });
    if (!r.ok) return { query: routeByRule(question, ctx), source: 'fallback' };
    const query = fromChoice(r.data, question, ctx);
    const oldest = this.known.keys().next();
    if (this.known.size >= REMEMBERED && oldest.done !== true) this.known.delete(oldest.value);
    this.known.set(key, query);
    return { query, source: 'ai' };
  }
}

export function registerAskRoutes(app: FastifyInstance, pool: pg.Pool): void {
  const understanding = new Understanding(app.ai);

  /** §8.10 — open to everyone; visitors get a lower limit than signed-in fans. */
  app.post(
    '/api/matches/:id/ask',
    { preHandler: app.optionalUser },
    async (request: FastifyRequest<{ Params: { id: string } }>): Promise<AskResponse> => {
      const body = AskBodySchema.safeParse(request.body);
      if (!body.success) throw validationError(body.error);
      const { user } = request;
      await enforceRateLimit(pool, user === null ? `ask:ip:${request.ip}` : `ask:user:${user.id}`, {
        limit: user === null ? 5 : 15,
        windowMs: 60_000,
      });
      const ctx = await loadContext(pool, request.params.id);
      const { query, source } = await understanding.of(body.data.question, ctx);
      // One snapshot, so all the numbers in an answer are from the same ball.
      const answer = await withTransaction(pool, (c) => answerQuery(c, request.params.id, query), {
        isolation: 'repeatable read',
        readOnly: true,
      });
      return { ...answer, source, intent: query.intent };
    },
  );
}
