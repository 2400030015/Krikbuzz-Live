import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type CryptoKey } from 'jose';
import { AuthResponseSchema } from '@krikbuzz/shared';
import type { DbHandle } from '../../src/db/client.js';
import { googleVerifier } from '../../src/modules/auth/google.js';
import { GOOD_PASSWORD, buildTestApp, randomIp, uniqueEmail } from '../helpers/app.js';
import { openTestDb } from '../helpers/db.js';

const CLIENT = '1234-test.apps.googleusercontent.com';
let h: DbHandle;
let app: FastifyInstance;
let key: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  h = openTestDb();
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwks = createLocalJWKSet({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' }],
  });
  app = await buildTestApp(h, {
    env: { GOOGLE_CLIENT_ID: CLIENT },
    google: googleVerifier(CLIENT, jwks),
  });
});
afterAll(async () => {
  await app.close();
  await h.close();
});

const credential = (
  claims: Record<string, unknown>,
  o: { aud?: string; iss?: string; exp?: number; key?: CryptoKey } = {},
) =>
  new SignJWT({ email_verified: true, name: 'Asha Rao', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(o.iss ?? 'https://accounts.google.com')
    .setAudience(o.aud ?? CLIENT)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? Math.floor(Date.now() / 1000) + 600)
    .sign(o.key ?? key);
const post = (url: string, payload: Record<string, unknown>, a = app) =>
  a.inject({ method: 'POST', url, payload, remoteAddress: randomIp() });
const google = async (c: string) => post('/api/auth/google', { credential: c });

describe('sign in with Google', () => {
  it('creates a fan once, then signs the same person in, even with a new address', async () => {
    const sub = `g-${uniqueEmail()}`;
    const first = await google(await credential({ sub, email: uniqueEmail(), role: 'admin' }));
    expect(first.statusCode).toBe(200);
    const a = AuthResponseSchema.parse(first.json());
    expect(a.user).toMatchObject({ name: 'Asha Rao', role: 'fan' });
    const b = AuthResponseSchema.parse(
      (await google(await credential({ sub, email: uniqueEmail() }))).json(),
    );
    expect(b.user.id).toBe(a.user.id);
    const me = await app.inject({
      url: '/api/me',
      headers: { authorization: `Bearer ${b.token}` },
    });
    expect(me.statusCode).toBe(200);
    // It has no password, so no password opens it.
    const login = await post('/api/auth/login', { email: a.user.email, password: GOOD_PASSWORD });
    expect(login.statusCode).toBe(401);
  });

  it('two first sign-ins at once make one account', async () => {
    const c = await credential({ sub: `g-${uniqueEmail()}`, email: uniqueEmail() });
    const all = await Promise.all(Array.from({ length: 6 }, () => google(c)));
    expect(all.map((r) => r.statusCode)).toEqual(Array(6).fill(200));
    expect(new Set(all.map((r) => AuthResponseSchema.parse(r.json()).user.id)).size).toBe(1);
  });

  it('never opens an account that was made with a password', async () => {
    const email = uniqueEmail();
    await post('/api/auth/signup', { email, password: GOOD_PASSWORD, name: 'First' });
    const r = await google(await credential({ sub: `g-${email}`, email }));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: { code: 'EMAIL_TAKEN' } });
    expect(r.body).not.toContain('token');
  });

  it('refuses a wrong site, issuer, key, unverified address, old or broken credential', async () => {
    const who = { sub: 'x', email: uniqueEmail() };
    const bad = [
      await credential(who, { aud: 'other.apps.googleusercontent.com' }),
      await credential(who, { iss: 'https://evil.example' }),
      await credential(who, { key: otherKey }),
      await credential(who, { exp: Math.floor(Date.now() / 1000) - 120 }),
      await credential({ ...who, email_verified: false }),
      'not-a-token',
    ];
    for (const c of bad) expect((await google(c)).statusCode).toBe(401);
    expect((await post('/api/auth/google', {})).statusCode).toBe(400);
    const { rowCount } = await h.pool.query('SELECT 1 FROM users WHERE email = $1', [who.email]);
    expect(rowCount).toBe(0);
  });

  it('is off without a client id', async () => {
    expect((await app.inject('/api/auth/google')).json()).toEqual({ clientId: CLIENT });
    const off = await buildTestApp(h);
    try {
      expect((await off.inject('/api/auth/google')).json()).toEqual({ clientId: null });
      const r = await post('/api/auth/google', { credential: 'x' }, off);
      expect(r.statusCode).toBe(404);
    } finally {
      await off.close();
    }
  });
});
