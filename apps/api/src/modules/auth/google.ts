import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { EmailSchema } from '@krikbuzz/shared';

/** Who Google says is signing in. `sub` never changes, an email address can. */
export interface GoogleUser {
  sub: string;
  email: string;
  name: string;
}
/** Returns null for a credential that is not a valid Google sign-in to this site. */
export type GoogleVerifier = (credential: string) => Promise<GoogleUser | null>;

const googleKeys = () =>
  createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), {
    timeoutDuration: 5_000,
  });

/** Checks the signature with Google's public keys, and that it was issued for our client id. */
export function googleVerifier(
  clientId: string,
  keys: JWTVerifyGetKey = googleKeys(),
): GoogleVerifier {
  return async (credential) => {
    try {
      const { payload } = await jwtVerify(credential, keys, {
        algorithms: ['RS256'],
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience: clientId,
        clockTolerance: 30,
        requiredClaims: ['sub', 'exp', 'iat'],
      });
      const email = EmailSchema.safeParse(payload.email);
      if (payload.email_verified !== true || !email.success || payload.sub === undefined) {
        return null;
      }
      const given = typeof payload.name === 'string' ? payload.name.trim() : '';
      const name = Array.from(given === '' ? 'Cricket fan' : given)
        .slice(0, 40)
        .join('')
        .trim();
      return { sub: payload.sub, email: email.data, name };
    } catch (err) {
      // Google's keys could not be fetched: our problem, not a bad credential.
      if (err instanceof joseErrors.JWKSTimeout) throw err;
      if (err instanceof joseErrors.JOSEError && err.code !== 'ERR_JOSE_GENERIC') return null;
      throw err;
    }
  };
}
