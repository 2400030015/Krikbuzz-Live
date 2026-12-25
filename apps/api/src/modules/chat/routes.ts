import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  ChatBodySchema,
  ChatQuerySchema,
  type ChatList,
  type ChatMessage,
  type NonBallEvent,
} from '@krikbuzz/shared';
import { sqlState, withTransaction } from '../../db/tx.js';
import { HttpError, unauthorized, validationError } from '../../lib/errors.js';
import { enforceRateLimit } from '../../lib/rate-limit.js';
import { streamByPublicId } from '../matches/routes.js';
import { Moderator, type Decision } from './moderation.js';

/** Official limit: 5 messages in 10 seconds. */
const LIMIT = { limit: 5, windowMs: 10_000 };
const UNIQUE_VIOLATION = '23505';

interface Row {
  id: number;
  chat_seq: number | null;
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
  category: string | null;
}
const SELECT = `SELECT c.id, c.chat_seq, c.user_id, u.name, c.text, c.created_at,
                       r.categories[1] AS category
                  FROM chat_messages c JOIN users u ON u.id = c.user_id
                  LEFT JOIN moderation_results r ON r.message_id = c.id`;

const toMessage = (publicId: string, r: Row, chatSeq: number): ChatMessage => ({
  id: String(r.id),
  chatSeq,
  matchId: publicId,
  user: { id: r.user_id, name: r.name },
  text: r.text,
  createdAt: r.created_at.toISOString(),
});

const blocked = (category: string | null) =>
  new HttpError(422, 'MESSAGE_BLOCKED', 'Message not posted: it breaks the chat rules', {
    category: category ?? 'abuse',
  });

/** Saves a message, published or blocked. The counter row makes `chat_seq` free of gaps. */
async function save(
  pool: pg.Pool,
  m: { streamId: string; matchId: string; userId: string; text: string; key: string | null },
  d: Decision,
  latencyMs: number,
): Promise<number> {
  return withTransaction(pool, async (c) => {
    const next = d.allowed
      ? await c.query<{ last_chat_seq: number }>(
          `UPDATE chat_streams SET last_chat_seq = last_chat_seq + 1 WHERE stream_id = $1
           RETURNING last_chat_seq`,
          [m.streamId],
        )
      : null;
    const seq = next?.rows[0]?.last_chat_seq ?? null;
    if (d.allowed && seq === null) throw new Error('stream has no chat counter');
    const r = await c.query<{ id: number }>(
      `INSERT INTO chat_messages (stream_id, match_id, user_id, text, status, chat_seq, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [m.streamId, m.matchId, m.userId, m.text, d.allowed ? 'published' : 'blocked', seq, m.key],
    );
    const id = r.rows[0]?.id;
    if (id === undefined) throw new Error('chat message was not saved');
    await c.query(
      `INSERT INTO moderation_results (message_id, decision, categories, source, model, confidence, latency_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        d.allowed ? 'allow' : 'block',
        d.category === null ? [] : [d.category],
        d.source,
        d.model,
        d.confidence,
        latencyMs,
      ],
    );
    return id;
  });
}

export function registerChatRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  publish: (publicId: string, ev: NonBallEvent) => void,
): void {
  const moderator = new Moderator(app.ai);

  /** The stored outcome of a message: the message itself, or the same refusal as before. */
  const outcome = (publicId: string, r: Row): { message: ChatMessage } => {
    if (r.chat_seq === null) throw blocked(r.category);
    return { message: toMessage(publicId, r, r.chat_seq) };
  };
  const byKey = async (userId: string, key: string): Promise<Row | undefined> =>
    (
      await pool.query<Row>(`${SELECT} WHERE c.user_id = $1 AND c.idempotency_key = $2`, [
        userId,
        key,
      ])
    ).rows[0];

  /** §8.9 — limit, word list, AI, save, and only then show it to everyone. */
  app.post(
    '/api/matches/:id/chat',
    { preHandler: app.requireUser },
    async (request: FastifyRequest<{ Params: { id: string } }>) => {
      const { user } = request;
      if (user === null) throw unauthorized();
      const body = ChatBodySchema.safeParse(request.body);
      if (!body.success) throw validationError(body.error);
      const header = z.uuid().optional().safeParse(request.headers['idempotency-key']);
      if (!header.success) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Idempotency-Key must be a UUID');
      }
      const key = header.data ?? null;
      const { text } = body.data;
      const stream = await streamByPublicId(pool, request.params.id);
      if (stream.current_match_id === null) {
        throw new HttpError(404, 'MATCH_NOT_FOUND', 'The match has not started');
      }
      if (key !== null) {
        const before = await byKey(user.id, key);
        if (before !== undefined) return outcome(stream.public_id, before);
      }

      await enforceRateLimit(pool, `chat:${stream.id}:${user.id}`, LIMIT);
      const started = Date.now();
      const decision = await moderator.check(text);
      let id: number;
      try {
        id = await save(
          pool,
          { streamId: stream.id, matchId: stream.current_match_id, userId: user.id, text, key },
          decision,
          Date.now() - started,
        );
      } catch (err) {
        // The same request arrived twice at once: both get the first one's outcome.
        const other =
          key !== null && sqlState(err) === UNIQUE_VIOLATION
            ? await byKey(user.id, key)
            : undefined;
        if (other === undefined) throw err;
        return outcome(stream.public_id, other);
      }
      const row = (await pool.query<Row>(`${SELECT} WHERE c.id = $1`, [id])).rows[0];
      if (row === undefined) throw new Error('chat message was not saved');
      const result = outcome(stream.public_id, row);
      publish(stream.public_id, { ...result.message, type: 'chat', id: `m:${result.message.id}` });
      return result;
    },
  );

  /** Published messages only: the newest page, or the ones after or before a `chatSeq`. */
  app.get<{ Params: { id: string } }>(
    '/api/matches/:id/chat',
    async (request): Promise<ChatList> => {
      const q = ChatQuerySchema.safeParse(request.query);
      if (!q.success) throw validationError(q.error);
      const { afterSeq, beforeSeq, limit } = q.data;
      const stream = await streamByPublicId(pool, request.params.id);
      const forward = afterSeq !== undefined;
      const r = await pool.query<Row & { chat_seq: number }>(
        `${SELECT} WHERE c.stream_id = $1 AND c.chat_seq ${forward ? '>' : '<'} $2
        ORDER BY c.chat_seq ${forward ? 'ASC' : 'DESC'} LIMIT $3`,
        [stream.id, afterSeq ?? beforeSeq ?? Number.MAX_SAFE_INTEGER, limit + 1],
      );
      const rows = r.rows.slice(0, limit);
      if (!forward) rows.reverse();
      return {
        messages: rows.map((x) => toMessage(stream.public_id, x, x.chat_seq)),
        hasMore: r.rows.length > limit,
      };
    },
  );
}
