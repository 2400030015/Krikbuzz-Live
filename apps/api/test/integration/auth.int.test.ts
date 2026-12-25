import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { SignJWT } from 'jose';
import { AuthResponseSchema, ErrorEnvelopeSchema } from '@krikbuzz/shared';
import { LOG_REDACT_PATHS } from '../../src/app.js';
import type { DbHandle } from '../../src/db/client.js';
import { createAdmin, promoteAdmin } from '../../src/modules/auth/admin.js';
import { JWT_AUDIENCE, JWT_ISSUER, createJwtService } from '../../src/modules/auth/jwt.js';
import { openTestDb } from '../helpers/db.js';
import {
  GOOD_PASSWORD,
  TEST_JWT_SECRET,
  buildTestApp,
  randomIp,
  uniqueEmail,
} from '../helpers/app.js';

let h: DbHandle;
let app: FastifyInstance;

beforeAll(async () => {
  h = openTestDb();
  app = await buildTestApp(h, {
    setup: (a) => {
      // Stand-in for admin-only endpoints (simulate arrives in P4; SEC-02 re-runs there).
      a.post('/__test/admin-only', { preHandler: a.requireAdmin }, () => ({ ok: true }));
    },
  });
});
afterAll(async () => {
  await app.close();
  await h.close();
});

const post = (url: string, payload: unknown, opts: { ip?: string; token?: string } = {}) =>
  app.inject({
    method: 'POST',
    url,
    payload: payload as Record<string, unknown>,
    remoteAddress: opts.ip ?? randomIp(),
    headers: opts.token === undefined ? {} : { authorization: `Bearer ${opts.token}` },
  });

const get = (url: string, token?: string) =>
  app.inject({
    method: 'GET',
    url,
    remoteAddress: randomIp(),
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });

async function signupFan(email = uniqueEmail()) {
  const res = await post('/api/auth/signup', { email, password: GOOD_PASSWORD, name: 'Riya' });
  expect(res.statusCode).toBe(200);
  return AuthResponseSchema.parse(res.json());
}

describe('POST /api/auth/signup (official contract §8.3)', () => {
  it('accepts the exact official body and returns {token, user}', async () => {
    const email = uniqueEmail();
    const res = await post('/api/auth/signup', { email, password: GOOD_PASSWORD, name: 'Riya' });
    expect(res.statusCode).toBe(200);
    const body = AuthResponseSchema.parse(res.json());
    expect(Object.keys(res.json<object>()).sort()).toEqual(['token', 'user']);
    expect(body.user).toMatchObject({ email, name: 'Riya', role: 'fan' });
    const claims = await createJwtService(TEST_JWT_SECRET, '12h').verify(body.token);
    expect(claims?.sub).toBe(body.user.id);
  });

  it('SEC-01: ignores role:"admin" in the body (user is a fan)', async () => {
    const res = await post('/api/auth/signup', {
      email: uniqueEmail(),
      password: GOOD_PASSWORD,
      name: 'Eve',
      role: 'admin',
    });
    expect(res.statusCode).toBe(200);
    expect(AuthResponseSchema.parse(res.json()).user.role).toBe('fan');
  });

  it.each([
    [{ password: GOOD_PASSWORD, name: 'A' }],
    [{ email: 'x@example.com', name: 'A' }],
    [{ email: 'x@example.com', password: GOOD_PASSWORD }],
    [{ email: 'nope', password: GOOD_PASSWORD, name: 'A' }],
  ])('returns 400 VALIDATION_ERROR for %j', async (body) => {
    const res = await post('/api/auth/signup', body);
    expect(res.statusCode).toBe(400);
    expect(ErrorEnvelopeSchema.parse(res.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('SEC-01b: rejects a 7-character password and a password equal to the email', async () => {
    const short = await post('/api/auth/signup', {
      email: uniqueEmail(),
      password: 'abc1234',
      name: 'A',
    });
    expect(short.statusCode).toBe(400);
    expect(ErrorEnvelopeSchema.parse(short.json()).error.code).toBe('VALIDATION_ERROR');
    const email = uniqueEmail();
    const same = await post('/api/auth/signup', { email, password: email, name: 'A' });
    expect(same.statusCode).toBe(400);
    expect(ErrorEnvelopeSchema.parse(same.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it.each(['password123', 'Password123', 'Test1234', 'pass1234', '12345678'])(
    'I-11: a fan can sign up and log in with the common password %s',
    async (password) => {
      const email = uniqueEmail();
      const signup = await post('/api/auth/signup', { email, password, name: 'A' });
      expect(signup.statusCode).toBe(200);
      const login = await post('/api/auth/login', { email, password });
      expect(login.statusCode).toBe(200);
    },
  );

  it('SEC-01b: duplicate email returns 409 EMAIL_TAKEN without a token, even with the right password', async () => {
    const email = uniqueEmail();
    await signupFan(email);
    const again = await post('/api/auth/signup', {
      email: email.toUpperCase(),
      password: GOOD_PASSWORD,
      name: 'Riya',
    });
    expect(again.statusCode).toBe(409);
    const body = again.json<Record<string, unknown>>();
    expect(body).not.toHaveProperty('token');
    expect(ErrorEnvelopeSchema.parse(body).error.code).toBe('EMAIL_TAKEN');
  });

  it('concurrent signups for one email create exactly one account', async () => {
    const email = uniqueEmail('race');
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        post('/api/auth/signup', { email, password: GOOD_PASSWORD, name: 'R' }),
      ),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409, 409]);
    const n = await h.pool.query('SELECT 1 FROM users WHERE email = $1', [email]);
    expect(n.rowCount).toBe(1);
  });

  it('stores an argon2id hash, never the password', async () => {
    const email = uniqueEmail();
    await signupFan(email);
    const r = await h.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE email = $1',
      [email],
    );
    expect(r.rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
    expect(r.rows[0]?.password_hash).not.toContain(GOOD_PASSWORD);
  });
});

describe('POST /api/auth/login (official contract §8.4)', () => {
  it('accepts the exact official body and returns {token, user}', async () => {
    const email = uniqueEmail();
    await signupFan(email);
    const res = await post('/api/auth/login', { email, password: GOOD_PASSWORD });
    expect(res.statusCode).toBe(200);
    const body = AuthResponseSchema.parse(res.json());
    expect(body.user.email).toBe(email);
    const me = await get('/api/me', body.token);
    expect(me.statusCode).toBe(200);
    expect(me.json<{ user: { id: string } }>().user.id).toBe(body.user.id);
  });

  it('returns an identical 401 for a wrong password and an unknown email', async () => {
    const email = uniqueEmail();
    await signupFan(email);
    const wrong = await post('/api/auth/login', { email, password: 'cover-drive-43' });
    const unknown = await post('/api/auth/login', {
      email: uniqueEmail(),
      password: GOOD_PASSWORD,
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.body).toBe(unknown.body);
    expect(ErrorEnvelopeSchema.parse(wrong.json()).error.code).toBe('INVALID_CREDENTIALS');
  });

  it('returns 400 for a missing password', async () => {
    const res = await post('/api/auth/login', { email: uniqueEmail() });
    expect(res.statusCode).toBe(400);
  });

  it('SEC-12: brute force from one IP is rate limited with Retry-After', async () => {
    const ip = randomIp();
    const email = uniqueEmail();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      codes.push(
        (await post('/api/auth/login', { email, password: `guess-${i}-xyz` }, { ip })).statusCode,
      );
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
    const limited = await post('/api/auth/login', { email, password: 'x-guess-xyz' }, { ip });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect(ErrorEnvelopeSchema.parse(limited.json()).error.code).toBe('RATE_LIMITED');
    // Another IP is unaffected.
    expect((await post('/api/auth/login', { email, password: 'x-guess-xyz' })).statusCode).toBe(
      401,
    );
  });
});

describe('guards (SEC-02 … SEC-06)', () => {
  it('SEC-03: no token or a malformed header → 401', async () => {
    expect((await get('/api/me')).statusCode).toBe(401);
    const bad = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: 'Token abc' },
    });
    expect(bad.statusCode).toBe(401);
    expect(ErrorEnvelopeSchema.parse(bad.json()).error.code).toBe('UNAUTHORIZED');
  });

  it('SEC-04: a token signed with another secret → 401', async () => {
    const { user } = await signupFan();
    const forged = await createJwtService('attacker-secret-0123456789abcdefghijkl', '12h').sign({
      sub: user.id,
      role: 'admin',
      tv: 0,
    });
    expect((await get('/api/me', forged)).statusCode).toBe(401);
    expect((await post('/__test/admin-only', {}, { token: forged })).statusCode).toBe(401);
  });

  it('SEC-05: an expired token for a real user → 401', async () => {
    const { user } = await signupFan();
    const now = Math.floor(Date.now() / 1000);
    const expired = await new SignJWT({ role: 'fan', tv: 0 })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(user.id)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt(now - 13 * 3600)
      .setExpirationTime(now - 3600)
      .sign(new TextEncoder().encode(TEST_JWT_SECRET));
    const res = await get('/api/me', expired);
    expect(res.statusCode).toBe(401);
    expect(ErrorEnvelopeSchema.parse(res.json()).error.code).toBe('UNAUTHORIZED');
  });

  it('SEC-02: a fan token on an admin-only route → 403; no token → 401', async () => {
    const { token } = await signupFan();
    const res = await post('/__test/admin-only', {}, { token });
    expect(res.statusCode).toBe(403);
    expect(ErrorEnvelopeSchema.parse(res.json()).error.code).toBe('FORBIDDEN');
    expect((await post('/__test/admin-only', {})).statusCode).toBe(401);
  });

  it('a JWT role claim alone never grants admin (role comes from the database)', async () => {
    const { user } = await signupFan();
    const selfSigned = await createJwtService(TEST_JWT_SECRET, '12h').sign({
      sub: user.id,
      role: 'admin',
      tv: 0,
    });
    expect((await post('/__test/admin-only', {}, { token: selfSigned })).statusCode).toBe(403);
  });

  it('an admin token passes the admin guard', async () => {
    const email = uniqueEmail('admin');
    const created = await createAdmin(h.pool, { email, password: GOOD_PASSWORD, name: 'Ops' });
    expect(created.status).toBe('created');
    const login = AuthResponseSchema.parse(
      (await post('/api/auth/login', { email, password: GOOD_PASSWORD })).json(),
    );
    expect(login.user.role).toBe('admin');
    expect((await post('/__test/admin-only', {}, { token: login.token })).statusCode).toBe(200);
  });

  it('SEC-06: bumping token_version or demoting rejects the old admin token on the next request', async () => {
    const email = uniqueEmail('admin');
    await createAdmin(h.pool, { email, password: GOOD_PASSWORD, name: 'Ops' });
    const t1 = AuthResponseSchema.parse(
      (await post('/api/auth/login', { email, password: GOOD_PASSWORD })).json(),
    ).token;
    expect((await post('/__test/admin-only', {}, { token: t1 })).statusCode).toBe(200);
    await h.pool.query("UPDATE users SET role = 'fan' WHERE email = $1", [email]);
    expect((await post('/__test/admin-only', {}, { token: t1 })).statusCode).toBe(403);
    await h.pool.query("UPDATE users SET role = 'admin' WHERE email = $1", [email]);
    expect((await post('/__test/admin-only', {}, { token: t1 })).statusCode).toBe(200);
    await h.pool.query('UPDATE users SET token_version = token_version + 1 WHERE email = $1', [
      email,
    ]);
    expect((await post('/__test/admin-only', {}, { token: t1 })).statusCode).toBe(401);
    expect((await get('/api/me', t1)).statusCode).toBe(401);
  });

  it('a token for a deleted user is rejected', async () => {
    const { token, user } = await signupFan();
    await h.pool.query('DELETE FROM users WHERE id = $1', [user.id]);
    expect((await get('/api/me', token)).statusCode).toBe(401);
  });
});

describe('admin provisioning (SEC-07)', () => {
  it('create-admin refuses an existing fan email and leaves the role unchanged', async () => {
    const email = uniqueEmail();
    const { user } = await signupFan(email);
    const r = await createAdmin(h.pool, { email, password: 'another-strong-pass-9', name: 'Ops' });
    expect(r).toEqual({ status: 'refused_existing_fan', userId: user.id });
    const row = await h.pool.query<{ role: string; token_version: number }>(
      'SELECT role, token_version FROM users WHERE id = $1',
      [user.id],
    );
    expect(row.rows[0]).toEqual({ role: 'fan', token_version: 0 });
  });

  it('create-admin is idempotent for an existing admin and audits creation once', async () => {
    const email = uniqueEmail('admin');
    const a = await createAdmin(h.pool, { email, password: GOOD_PASSWORD, name: 'Ops' });
    const b = await createAdmin(h.pool, { email, password: GOOD_PASSWORD, name: 'Ops' });
    expect(a.status).toBe('created');
    expect(b.status).toBe('exists_admin');
    const audit = await h.pool.query(
      "SELECT 1 FROM admin_audit_log WHERE action = 'admin.create' AND target = $1",
      [a.userId],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('create-admin rejects weak passwords', async () => {
    await expect(
      createAdmin(h.pool, { email: uniqueEmail(), password: 'password1', name: 'Ops' }),
    ).rejects.toThrow(/rejected/);
  });

  it('promote-admin requires --confirm, promotes, bumps token_version and audits', async () => {
    const email = uniqueEmail();
    const { token } = await signupFan(email);
    await expect(promoteAdmin(h.pool, { email, confirm: false })).rejects.toThrow(/confirm/);
    expect(await promoteAdmin(h.pool, { email, confirm: true })).toBe('promoted');
    expect(await promoteAdmin(h.pool, { email, confirm: true })).toBe('already_admin');
    expect(await promoteAdmin(h.pool, { email: uniqueEmail(), confirm: true })).toBe('not_found');
    expect((await get('/api/me', token)).statusCode).toBe(401);
    const fresh = AuthResponseSchema.parse(
      (await post('/api/auth/login', { email, password: GOOD_PASSWORD })).json(),
    );
    expect(fresh.user.role).toBe('admin');
    const audit = await h.pool.query(
      "SELECT 1 FROM admin_audit_log WHERE action = 'admin.promote' AND target = $1",
      [fresh.user.id],
    );
    expect(audit.rowCount).toBe(1);
  });
});

describe('SEC-13: logs never contain secrets', () => {
  it('redacts passwords, tokens and authorization headers', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    const logger = pino(
      { level: 'trace', redact: { paths: LOG_REDACT_PATHS, censor: '[redacted]' } },
      sink,
    );
    const logged = await buildTestApp(h, { loggerInstance: logger });
    try {
      const email = uniqueEmail();
      const password = 'very-unique-pass-7731';
      const s = await logged.inject({
        method: 'POST',
        url: '/api/auth/signup',
        remoteAddress: randomIp(),
        payload: { email, password, name: 'Log' },
      });
      const { token } = AuthResponseSchema.parse(s.json());
      await logged.inject({
        method: 'GET',
        url: '/api/me',
        headers: { authorization: `Bearer ${token}` },
      });
      await logged.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: randomIp(),
        payload: { email, password: 'wrong-pass-9911' },
      });
      // Explicitly logging sensitive objects is also redacted.
      logged.log.info({ password, token, user: { passwordHash: 'x', password } }, 'probe');
      const all = lines.join('');
      expect(lines.length).toBeGreaterThan(3);
      expect(all).not.toContain(password);
      expect(all).not.toContain('wrong-pass-9911');
      expect(all).not.toContain(token);
      expect(all).toContain('[redacted]');
    } finally {
      await logged.close();
    }
  });
});
