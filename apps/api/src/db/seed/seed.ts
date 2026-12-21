import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { eq, sql } from 'drizzle-orm';
import { dbFor } from '../client.js';
import { withTransaction } from '../tx.js';
import { matchStreams, players, teams } from '../schema/index.js';
import { DEMO_STREAM_PUBLIC_ID, SEED_TEAMS } from './data.js';

export interface SeedResult {
  teams: number;
  players: number;
  streams: number;
  inserted: { teams: number; players: number; streams: number };
}

/**
 * Idempotent seed (plan P1-T10): inserts missing rows by natural key and never modifies
 * existing ones. The demo stream gets a random stream_instance_id once, at creation, so
 * clients can detect a database reset. The first match cycle is created by the simulator.
 */
export async function seed(pool: pg.Pool): Promise<SeedResult> {
  return withTransaction(pool, async (client) => {
    const db = dbFor(client);
    const inserted = { teams: 0, players: 0, streams: 0 };

    for (const team of SEED_TEAMS) {
      const t = await db
        .insert(teams)
        .values({ name: team.name, shortCode: team.shortCode, color: team.color })
        .onConflictDoNothing({ target: teams.name })
        .returning({ id: teams.id });
      inserted.teams += t.length;

      const [row] = await db.select({ id: teams.id }).from(teams).where(eq(teams.name, team.name));
      if (row === undefined) throw new Error(`team ${team.name} missing after insert`);

      const p = await db
        .insert(players)
        .values(team.players.map((pl, i) => ({ ...pl, teamId: row.id, battingOrder: i + 1 })))
        .onConflictDoNothing({ target: [players.teamId, players.battingOrder] })
        .returning({ id: players.id });
      inserted.players += p.length;
    }

    const s = await db
      .insert(matchStreams)
      .values({ publicId: DEMO_STREAM_PUBLIC_ID, streamInstanceId: randomUUID() })
      .onConflictDoNothing({ target: matchStreams.publicId })
      .returning({ id: matchStreams.id });
    inserted.streams += s.length;

    await db.execute(sql`
      INSERT INTO chat_streams (stream_id)
      SELECT id FROM match_streams WHERE public_id = ${DEMO_STREAM_PUBLIC_ID}
      ON CONFLICT (stream_id) DO NOTHING`);

    const count = async (table: typeof teams | typeof players | typeof matchStreams) =>
      (await db.select({ n: sql<number>`count(*)::int` }).from(table))[0]?.n ?? 0;

    return {
      teams: await count(teams),
      players: await count(players),
      streams: await count(matchStreams),
      inserted,
    };
  });
}
