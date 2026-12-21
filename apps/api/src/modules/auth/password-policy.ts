import { dictionary } from '@zxcvbn-ts/language-common';

/** The 10,000 most common breached passwords, ranked (plan I-11). */
const COMMON_PASSWORDS: ReadonlySet<string> = new Set(
  dictionary['passwords-common'].slice(0, 10_000),
);

export type WeakPasswordReason = 'common' | 'equals_email';

/** Server-side checks beyond length (lengths are enforced by the shared schema). */
export function weakPasswordReason(password: string, email: string): WeakPasswordReason | null {
  const normalised = password.trim().toLowerCase();
  if (normalised === email.toLowerCase()) return 'equals_email';
  if (COMMON_PASSWORDS.has(password) || COMMON_PASSWORDS.has(normalised)) return 'common';
  return null;
}

export const COMMON_PASSWORD_COUNT = COMMON_PASSWORDS.size;
