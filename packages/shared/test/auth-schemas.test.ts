import { describe, expect, it } from 'vitest';
import { LoginBodySchema, SignupBodySchema } from '../src/index.js';

describe('SignupBodySchema (official {email,password,name})', () => {
  it('accepts the official body and lower-cases the email', () => {
    const r = SignupBodySchema.parse({
      email: ' Riya@Example.COM ',
      password: 'cover-drive-42',
      name: ' Riya ',
    });
    expect(r).toEqual({ email: 'riya@example.com', password: 'cover-drive-42', name: 'Riya' });
  });

  it('strips unknown fields such as role', () => {
    const r = SignupBodySchema.parse({
      email: 'a@b.co',
      password: 'cover-drive-42',
      name: 'A',
      role: 'admin',
    });
    expect(r).not.toHaveProperty('role');
  });

  it.each([
    [{ password: 'cover-drive-42', name: 'A' }, 'email'],
    [{ email: 'a@b.co', name: 'A' }, 'password'],
    [{ email: 'a@b.co', password: 'cover-drive-42' }, 'name'],
    [{ email: 'not-an-email', password: 'cover-drive-42', name: 'A' }, 'email'],
    [{ email: 'a@b.co', password: 'short7!', name: 'A' }, 'password'],
    [{ email: 'a@b.co', password: 'x'.repeat(129), name: 'A' }, 'password'],
    [{ email: 'a@b.co', password: 'cover-drive-42', name: '   ' }, 'name'],
    [{ email: 'a@b.co', password: 'cover-drive-42', name: 'x'.repeat(41) }, 'name'],
    [{ email: 'longer@b.co', password: 'LONGER@b.co', name: 'A' }, 'password'],
  ])('rejects %j (field %s)', (body, field) => {
    const r = SignupBodySchema.safeParse(body);
    expect(r.success).toBe(false);
    expect(r.error?.issues.some((i) => i.path[0] === field)).toBe(true);
  });
});

describe('LoginBodySchema (official {email,password})', () => {
  it('accepts the official body', () => {
    expect(LoginBodySchema.parse({ email: 'A@B.co', password: 'x' })).toEqual({
      email: 'a@b.co',
      password: 'x',
    });
  });

  it('rejects missing fields', () => {
    expect(LoginBodySchema.safeParse({ email: 'a@b.co' }).success).toBe(false);
  });
});
