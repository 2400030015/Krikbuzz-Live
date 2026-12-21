import type pg from 'pg';
import { EngineError, type EnginePlayer, type EngineTeam } from '@krikbuzz/shared';

export interface TeamInfo {
  team: EngineTeam;
  name: string;
  short: string;
}

/** Teams and players are immutable seed data, so they are cached per process. */
const cache = new Map<string, TeamInfo>();

export async function loadTeams(
  c: pg.ClientBase,
  ids: readonly string[],
): Promise<Map<string, TeamInfo>> {
  const missing = ids.filter((id) => !cache.has(id));
  if (missing.length > 0) {
    const r = await c.query<{
      team_id: string;
      name: string;
      short_code: string;
      player_id: string;
      batting_order: number;
      bat_skill: number;
      bowl_skill: number;
      bowl_type: 'pace' | 'spin' | null;
      role: string;
    }>(
      `SELECT t.id AS team_id, t.name, t.short_code, p.id AS player_id, p.batting_order,
              p.bat_skill, p.bowl_skill, p.bowl_type, p.role
         FROM teams t JOIN players p ON p.team_id = t.id
        WHERE t.id = ANY($1::uuid[])
        ORDER BY t.id, p.batting_order`,
      [missing],
    );
    const grouped = new Map<string, { name: string; short: string; players: EnginePlayer[] }>();
    for (const row of r.rows) {
      let g = grouped.get(row.team_id);
      if (g === undefined) {
        g = { name: row.name, short: row.short_code, players: [] };
        grouped.set(row.team_id, g);
      }
      g.players.push({
        id: row.player_id,
        battingOrder: row.batting_order,
        batSkill: row.bat_skill,
        bowlSkill: row.bowl_skill,
        bowlType: row.bowl_type,
        isKeeper: row.role === 'wk',
      });
    }
    for (const [id, g] of grouped) {
      cache.set(id, { team: { id, players: g.players }, name: g.name, short: g.short });
    }
  }
  const out = new Map<string, TeamInfo>();
  for (const id of ids) {
    const t = cache.get(id);
    if (t === undefined) throw new EngineError('UNKNOWN_TEAM', `team ${id} has no players`);
    out.set(id, t);
  }
  return out;
}

/** The loaded team, or an EngineError if it was not in the map. */
export function infoOf(teams: ReadonlyMap<string, TeamInfo>, id: string): TeamInfo {
  const t = teams.get(id);
  if (t === undefined) throw new EngineError('UNKNOWN_TEAM', `team ${id} not loaded`);
  return t;
}
