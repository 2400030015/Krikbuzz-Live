import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';
import type { UserRole } from '@krikbuzz/shared';

export const JWT_ISSUER = 'krikbuzz-live';
export const JWT_AUDIENCE = 'krikbuzz-web';
const ALG = 'HS256';

export interface TokenClaims {
  sub: string;
  role: UserRole;
  /** users.token_version at issue time; bumping it revokes every older token. */
  tv: number;
}

export interface JwtService {
  sign(claims: TokenClaims): Promise<string>;
  verify(token: string): Promise<TokenClaims | null>;
}

export function createJwtService(secret: string, ttl: string): JwtService {
  const key = new TextEncoder().encode(secret);
  return {
    sign: ({ sub, role, tv }) =>
      new SignJWT({ role, tv })
        .setProtectedHeader({ alg: ALG, typ: 'JWT' })
        .setSubject(sub)
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(ttl)
        .sign(key),

    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: [ALG],
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          clockTolerance: 30,
          requiredClaims: ['sub', 'exp', 'iat'],
        });
        const { sub, role, tv } = payload as { sub?: unknown; role?: unknown; tv?: unknown };
        if (
          typeof sub !== 'string' ||
          (role !== 'fan' && role !== 'admin') ||
          typeof tv !== 'number'
        ) {
          return null;
        }
        return { sub, role, tv };
      } catch (err) {
        if (err instanceof joseErrors.JOSEError || err instanceof TypeError) return null;
        throw err;
      }
    },
  };
}
