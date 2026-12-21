import { sql } from 'drizzle-orm';
import { char, check, pgTable, smallint, text, unique, uuid } from 'drizzle-orm/pg-core';
import { pkUuid } from './common.js';

export const teams = pgTable(
  'teams',
  {
    id: pkUuid(),
    name: text('name').notNull().unique(),
    shortCode: char('short_code', { length: 3 }).notNull().unique(),
    color: text('color').notNull(),
  },
  (t) => [
    check('teams_color_hex', sql`${t.color} ~ '^#[0-9a-fA-F]{6}$'`),
    check('teams_short_code_upper', sql`${t.shortCode} ~ '^[A-Z]{3}$'`),
  ],
);

export const players = pgTable(
  'players',
  {
    id: pkUuid(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    name: text('name').notNull(),
    shortName: text('short_name').notNull(),
    battingOrder: smallint('batting_order').notNull(),
    role: text('role', { enum: ['bat', 'bowl', 'ar', 'wk'] }).notNull(),
    batSkill: smallint('bat_skill').notNull(),
    bowlSkill: smallint('bowl_skill').notNull(),
    bowlType: text('bowl_type', { enum: ['pace', 'spin'] }),
  },
  (t) => [
    unique('players_team_order_uq').on(t.teamId, t.battingOrder),
    check('players_batting_order', sql`${t.battingOrder} BETWEEN 1 AND 11`),
    check('players_role', sql`${t.role} IN ('bat','bowl','ar','wk')`),
    check('players_bat_skill', sql`${t.batSkill} BETWEEN 1 AND 100`),
    check('players_bowl_skill', sql`${t.bowlSkill} BETWEEN 0 AND 100`),
    check(
      'players_bowl_type',
      sql`(${t.bowlType} IS NULL AND ${t.bowlSkill} = 0) OR (${t.bowlType} IS NOT NULL AND ${t.bowlType} IN ('pace','spin') AND ${t.bowlSkill} > 0)`,
    ),
  ],
);
