import type pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { SignupBodySchema } from '@krikbuzz/shared';
import { withTransaction } from '../../db/tx.js';
import { hashPassword } from './password.js';
import { weakPasswordReason } from './password-policy.js';

export type CreateAdminResult =
  | { status: 'created'; userId: string }
  | { status: 'exists_admin'; userId: string }
  | { status: 'refused_existing_fan'; userId: string };

/**
 * Creates a NEW admin account (plan §14). Never elevates an existing account: if the
 * email already belongs to a fan, it refuses. Promotion is a separate, explicit command.
 */
export async function createAdmin(
  pool: pg.Pool,
  input: { email: string; password: string; name: string },
): Promise<CreateAdminResult> {
  const parsed = SignupBodySchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(
      `invalid admin details: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  const { email, password, name } = parsed.data;
  const weak = weakPasswordReason(password, email);
  if (weak !== null) throw new Error(`admin password rejected (${weak})`);
  const passwordHash = await hashPassword(password);

  return withTransaction(pool, async (c) => {
    const ins = await c.query<{ id: string }>(
      `INSERT INTO users (id, email, name, password_hash, role)
       VALUES ($4, $1, $2, $3, 'admin')
       ON CONFLICT (email) DO NOTHING RETURNING id`,
      [email, name, passwordHash, uuidv7()],
    );
    const created = ins.rows[0];
    if (created !== undefined) {
      await c.query(
        `INSERT INTO admin_audit_log (action, target, details) VALUES ('admin.create', $1, $2)`,
        [created.id, { email }],
      );
      return { status: 'created', userId: created.id };
    }
    const existing = await c.query<{ id: string; role: string }>(
      'SELECT id, role FROM users WHERE email = $1',
      [email],
    );
    const row = existing.rows[0];
    if (row === undefined) throw new Error('user vanished during admin creation');
    return row.role === 'admin'
      ? { status: 'exists_admin', userId: row.id }
      : { status: 'refused_existing_fan', userId: row.id };
  });
}

export type PromoteResult = 'promoted' | 'already_admin' | 'not_found';

/**
 * Explicit, audited promotion of an existing account (plan §14). Bumps token_version so
 * tokens issued before the change stop working and the user signs in again.
 */
export async function promoteAdmin(
  pool: pg.Pool,
  input: { email: string; confirm: boolean },
): Promise<PromoteResult> {
  if (!input.confirm) throw new Error('promotion requires explicit confirmation (--confirm)');
  const email = input.email.trim().toLowerCase();
  return withTransaction(pool, async (c) => {
    const r = await c.query<{ id: string; role: string }>(
      'SELECT id, role FROM users WHERE email = $1 FOR UPDATE',
      [email],
    );
    const u = r.rows[0];
    if (u === undefined) return 'not_found';
    if (u.role === 'admin') return 'already_admin';
    await c.query(
      `UPDATE users SET role = 'admin', token_version = token_version + 1 WHERE id = $1`,
      [u.id],
    );
    await c.query(
      `INSERT INTO admin_audit_log (action, target, details) VALUES ('admin.promote', $1, $2)`,
      [u.id, { email }],
    );
    return 'promoted';
  });
}
