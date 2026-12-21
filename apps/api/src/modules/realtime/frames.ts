import type pg from 'pg';
import type { BallDTO, EventType, NonBallEvent } from '@krikbuzz/shared';
import { BALL_DTO_COLUMNS, BALL_DTO_FROM, toBallDTO, type BallDtoRow } from '../matches/dto.js';

/** One serialised frame, built once per room and sent to many sockets (plan §9.2). */
export interface Frame {
  type: EventType;
  /** Ball frames only. */
  seq?: number;
  /** Non-ball frames only: the client dedupe key. */
  id?: string;
  json: string;
}

export interface BallFrameSource {
  dto: BallDTO;
  committedAt: Date;
}

export function ballFrame({ dto, committedAt }: BallFrameSource, broadcastAt = new Date()): Frame {
  return {
    type: 'ball',
    seq: dto.seq,
    json: JSON.stringify({
      type: 'ball',
      ...dto,
      committedAt: committedAt.toISOString(),
      broadcastAt: broadcastAt.toISOString(),
    }),
  };
}

export function eventFrame(ev: NonBallEvent): Frame {
  return { type: ev.type, id: ev.id, json: JSON.stringify(ev) };
}

interface PublishedRow extends BallDtoRow {
  committed_at: Date;
}

/**
 * Balls `after < seq ≤ upTo` (at most `limit`), ascending, with the commit time recorded
 * by the committing instance when it is known (ball_publications), else the insert time.
 */
export async function fetchBalls(
  db: pg.Pool | pg.ClientBase,
  streamId: string,
  after: number,
  upTo: number,
  limit: number,
): Promise<BallFrameSource[]> {
  const r = await db.query<PublishedRow>(
    `SELECT ${BALL_DTO_COLUMNS}, COALESCE(bp.committed_at, b.recorded_at) AS committed_at
     ${BALL_DTO_FROM}
     LEFT JOIN ball_publications bp ON bp.stream_id = b.stream_id AND bp.seq = b.seq
     WHERE b.stream_id = $1 AND b.seq > $2 AND b.seq <= $3
     ORDER BY b.seq LIMIT $4`,
    [streamId, after, upTo, limit],
  );
  return r.rows.map((row) => ({ dto: toBallDTO(row), committedAt: row.committed_at }));
}
