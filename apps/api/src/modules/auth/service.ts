import type pg from 'pg';
import { and, eq, sql } from 'drizzle-orm';
import {
  SignupBodySchema,
  LoginBodySchema,
  GoogleBodySchema,
  type AuthResponse,
  type PublicUser,
} from '@krikbuzz/shared';
import type { Db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { HttpError, forbidden, unauthorized, validationError } from '../../lib/errors.js';
import type { GoogleVerifier } from './google.js';
import type { JwtService } from './jwt.js';
import { hashPassword, needsRehash, verifyDummy, verifyPassword } from './password.js';

export interface AuthDeps {
  pool: pg.Pool;
  db: Db;
  jwt: JwtService;
  /** Null when Google sign-in is not set up. */
  google: GoogleVerifier | null;
}

export type UserRow = typeof users.$inferSelect;

export function toPublicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    createdAt: u.createdAt.toISOString(),
  };
}

async function issue(deps: AuthDeps, u: UserRow): Promise<AuthResponse> {
  const token = await deps.jwt.sign({ sub: u.id, role: u.role, tv: u.tokenVersion });
  return { token, user: toPublicUser(u) };
}

/**
 * POST /api/auth/signup — new fans only; an existing email is a 409, never a token.
 * Length and "not the email" are enforced by the schema. Common passwords are accepted for
 * fans (I-11); the web form hints at weak ones, and admin accounts still refuse them.
 */
export async function signup(deps: AuthDeps, body: unknown): Promise<AuthResponse> {
  const parsed = SignupBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { email, password, name } = parsed.data;

  const passwordHash = await hashPassword(password);
  const [created] = await deps.db
    .insert(users)
    .values({ email, name, passwordHash, role: 'fan' })
    .onConflictDoNothing({ target: users.email })
    .returning();
  if (created === undefined) {
    throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
  }
  return issue(deps, created);
}

const invalidCredentials = () =>
  new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');

/** POST /api/auth/login — identical response and timing for unknown email and wrong password. */
export async function login(deps: AuthDeps, body: unknown): Promise<AuthResponse> {
  const parsed = LoginBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { email, password } = parsed.data;

  const [u] = await deps.db.select().from(users).where(eq(users.email, email));
  if (u?.passwordHash == null) {
    await verifyDummy(password);
    throw invalidCredentials();
  }
  if (!(await verifyPassword(u.passwordHash, password))) throw invalidCredentials();

  const rehash = needsRehash(u.passwordHash) ? await hashPassword(password) : undefined;
  const [updated] = await deps.db
    .update(users)
    .set({ lastLoginAt: sql`now()`, ...(rehash === undefined ? {} : { passwordHash: rehash }) })
    .where(eq(users.id, u.id))
    .returning();
  return issue(deps, updated ?? u);
}

/**
 * POST /api/auth/google — signs in, or creates a fan account the first time. An account made with
 * a password is never joined to a Google one: sign-up does not check who owns an address, so
 * joining them would let whoever registered it first into the other person's account.
 */
export async function googleSignIn(deps: AuthDeps, body: unknown): Promise<AuthResponse> {
  if (deps.google === null) throw new HttpError(404, 'NOT_FOUND', 'Google sign-in is not set up');
  const parsed = GoogleBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const who = await deps.google(parsed.data.credential);
  if (who === null) {
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Google sign-in did not work. Try again.');
  }
  await deps.db
    .insert(users)
    .values({ email: who.email, name: who.name, googleSub: who.sub, role: 'fan' })
    .onConflictDoNothing();
  const [u] = await deps.db
    .update(users)
    .set({ lastLoginAt: sql`now()` })
    .where(eq(users.googleSub, who.sub))
    .returning();
  if (u === undefined) {
    throw new HttpError(
      409,
      'EMAIL_TAKEN',
      'This email already has an account with a password. Log in with the password instead.',
    );
  }
  return issue(deps, u);
}

/**
 * Resolves the caller from `Authorization: Bearer <jwt>` and re-reads the user from the
 * database on every request (no cache): deleted users, demoted admins and bumped
 * token_version are effective immediately (plan §14, SEC-06).
 */
export async function authenticate(
  deps: AuthDeps,
  authorization: string | undefined,
  options: { admin?: boolean } = {},
): Promise<UserRow> {
  const m =
    authorization === undefined ? null : /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(authorization);
  if (m?.[1] === undefined) throw unauthorized();
  const claims = await deps.jwt.verify(m[1]);
  if (claims === null) throw unauthorized('Invalid or expired token');

  const [u] = await deps.db
    .select()
    .from(users)
    .where(and(eq(users.id, claims.sub), eq(users.tokenVersion, claims.tv)));
  if (u === undefined) throw unauthorized('Invalid or expired token');
  if (options.admin === true && u.role !== 'admin') throw forbidden('Admin role required');
  return u;
}
