import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { createdAt, pkUuid } from './common.js';

export const users = pgTable(
  'users',
  {
    id: pkUuid(),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    /** Null for an account that signs in with Google. */
    passwordHash: text('password_hash'),
    googleSub: text('google_sub').unique(),
    role: text('role', { enum: ['fan', 'admin'] })
      .notNull()
      .default('fan'),
    tokenVersion: integer('token_version').notNull().default(0),
    createdAt: createdAt(),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  },
  (t) => [
    check('users_email_lower', sql`${t.email} = lower(${t.email})`),
    check('users_email_len', sql`char_length(${t.email}) BETWEEN 3 AND 254`),
    check('users_name_len', sql`char_length(${t.name}) BETWEEN 1 AND 40`),
    check('users_role', sql`${t.role} IN ('fan','admin')`),
    check('users_can_sign_in', sql`${t.passwordHash} IS NOT NULL OR ${t.googleSub} IS NOT NULL`),
    check('users_token_version', sql`${t.tokenVersion} >= 0`),
  ],
);
