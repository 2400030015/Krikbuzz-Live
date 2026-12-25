import { z } from 'zod';

/**
 * Official request bodies (plan §8.3, §8.4). Unknown fields are stripped, never applied,
 * so `role` in a signup body has no effect. Common passwords are accepted for
 * fans; the server refuses them only for admin accounts (plan I-11).
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export const EmailSchema = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((e) => e.toLowerCase());

export const SignupBodySchema = z
  .object({
    email: EmailSchema,
    password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
    name: z.string().trim().min(1).max(40),
  })
  .superRefine((body, ctx) => {
    if (body.password.trim().toLowerCase() === body.email) {
      ctx.addIssue({
        code: 'custom',
        path: ['password'],
        message: 'Password must not equal the email',
      });
    }
  });
export type SignupBody = z.infer<typeof SignupBodySchema>;

export const LoginBodySchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(PASSWORD_MAX),
});
export type LoginBody = z.infer<typeof LoginBodySchema>;

/** What Google's button gives the page: a signed statement of who the user is. */
export const GoogleBodySchema = z.object({ credential: z.string().min(1).max(4_096) });
export const GoogleConfigSchema = z.object({ clientId: z.string().nullable() });

export const UserRoleSchema = z.enum(['fan', 'admin']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const PublicUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  role: UserRoleSchema,
  createdAt: z.string(),
});
export type PublicUser = z.infer<typeof PublicUserSchema>;

/** `{ token, user }` — official auth response shape. */
export const AuthResponseSchema = z.object({ token: z.string().min(1), user: PublicUserSchema });
export type AuthResponse = z.infer<typeof AuthResponseSchema>;
