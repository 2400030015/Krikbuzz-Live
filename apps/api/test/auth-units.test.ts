import { describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import {
  ARGON2_PARAMS,
  hashPassword,
  needsRehash,
  verifyDummy,
  verifyPassword,
} from '../src/modules/auth/password.js';
import { COMMON_PASSWORD_COUNT, weakPasswordReason } from '../src/modules/auth/password-policy.js';
import { JWT_AUDIENCE, JWT_ISSUER, createJwtService } from '../src/modules/auth/jwt.js';

const SECRET = 'unit-test-secret-0123456789abcdefghijklmnop';
const key = new TextEncoder().encode(SECRET);
const claims = { sub: '0193f1e2-0000-7000-8000-000000000001', role: 'fan' as const, tv: 0 };

describe('password hashing (argon2id)', () => {
  it('hashes with the planned parameters and verifies', async () => {
    const h = await hashPassword('cover-drive-42');
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(ARGON2_PARAMS.memoryCost).toBe(19_456);
    expect(await verifyPassword(h, 'cover-drive-42')).toBe(true);
    expect(await verifyPassword(h, 'cover-drive-43')).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same-password-1')).not.toBe(await hashPassword('same-password-1'));
  });

  it('flags hashes made with other parameters for rehash', () => {
    expect(needsRehash('$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA')).toBe(false);
    expect(needsRehash('$argon2id$v=19$m=4096,t=3,p=1$c2FsdA$aGFzaA')).toBe(true);
    expect(needsRehash('$2b$10$bcrypt')).toBe(true);
  });

  it('returns false for malformed stored hashes and for the dummy check', async () => {
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
    expect(await verifyDummy('anything')).toBe(false);
  });
});

describe('password policy (I-11)', () => {
  it('bundles 10,000 common passwords', () => {
    expect(COMMON_PASSWORD_COUNT).toBe(10_000);
  });

  it('rejects common passwords, case-insensitively', () => {
    expect(weakPasswordReason('password1', 'a@b.co')).toBe('common');
    expect(weakPasswordReason('12345678', 'a@b.co')).toBe('common');
    expect(weakPasswordReason('Password1', 'a@b.co')).toBe('common');
  });

  it('rejects a password equal to the email', () => {
    expect(weakPasswordReason('Riya@Example.com', 'riya@example.com')).toBe('equals_email');
  });

  it('accepts an uncommon password', () => {
    expect(weakPasswordReason('cover-drive-42', 'riya@example.com')).toBeNull();
  });
});

describe('JWT (SEC-04, SEC-05)', () => {
  const jwt = createJwtService(SECRET, '12h');

  it('round-trips sub, role and tv with iss/aud/exp', async () => {
    const token = await jwt.sign(claims);
    expect(await jwt.verify(token)).toEqual(claims);
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString(),
    ) as Record<string, unknown>;
    expect(payload).toMatchObject({ iss: JWT_ISSUER, aud: JWT_AUDIENCE, role: 'fan', tv: 0 });
    expect((payload.exp as number) - (payload.iat as number)).toBe(12 * 3600);
  });

  it('rejects a token signed with another key', async () => {
    const other = createJwtService('another-secret-0123456789abcdefghijklmn', '12h');
    expect(await jwt.verify(await other.sign(claims))).toBeNull();
  });

  it('rejects alg "none"', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({ ...claims, iss: JWT_ISSUER, aud: JWT_AUDIENCE, iat: now, exp: now + 3600 }),
    ).toString('base64url');
    expect(await jwt.verify(`${header}.${body}.`)).toBeNull();
  });

  it('rejects an edited payload (role escalated) with the original signature', async () => {
    const [h, p, s] = (await jwt.sign(claims)).split('.');
    const edited = JSON.parse(Buffer.from(p ?? '', 'base64url').toString()) as Record<
      string,
      unknown
    >;
    edited.role = 'admin';
    const forged = `${h}.${Buffer.from(JSON.stringify(edited)).toString('base64url')}.${s}`;
    expect(await jwt.verify(forged)).toBeNull();
  });

  it('rejects expired tokens (beyond the 30 s tolerance)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = await new SignJWT({ role: 'fan', tv: 0 })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.sub)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt(now - 7200)
      .setExpirationTime(now - 60)
      .sign(key);
    expect(await jwt.verify(expired)).toBeNull();
  });

  it('rejects wrong issuer or audience, and HS512', async () => {
    const now = Math.floor(Date.now() / 1000);
    const build = (iss: string, aud: string, alg = 'HS256') =>
      new SignJWT({ role: 'fan', tv: 0 })
        .setProtectedHeader({ alg })
        .setSubject(claims.sub)
        .setIssuer(iss)
        .setAudience(aud)
        .setIssuedAt(now)
        .setExpirationTime(now + 600)
        .sign(key);
    expect(await jwt.verify(await build('evil', JWT_AUDIENCE))).toBeNull();
    expect(await jwt.verify(await build(JWT_ISSUER, 'other-app'))).toBeNull();
    expect(await jwt.verify(await build(JWT_ISSUER, JWT_AUDIENCE, 'HS512'))).toBeNull();
  });

  it('rejects garbage', async () => {
    expect(await jwt.verify('not.a.jwt')).toBeNull();
    expect(await jwt.verify('')).toBeNull();
  });
});
