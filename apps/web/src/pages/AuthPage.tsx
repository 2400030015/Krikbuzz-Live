import { useRef, useState, type SubmitEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, Navigate, useNavigate } from 'react-router';
import { LoginBodySchema, SignupBodySchema } from '@krikbuzz/shared';
import { ApiError, messageOf } from '../lib/api';
import { keys, postLogin, postSignup, queryClient } from '../lib/queries';
import { useAuth } from '../stores/auth';

type Field = 'name' | 'email' | 'password';
type Errors = Partial<Record<Field, string>>;
interface Values {
  name: string;
  email: string;
  password: string;
}

const HELP: Record<Field, string> = {
  name: 'Enter a name of up to 40 characters.',
  email: 'Enter an email address like name@example.com.',
  password: 'Use 8 to 128 characters.',
};

export function validate(mode: 'login' | 'signup', v: Values): Errors {
  const r = (mode === 'login' ? LoginBodySchema : SignupBodySchema).safeParse(v);
  if (r.success) return {};
  const errors: Errors = {};
  for (const issue of r.error.issues) {
    const field = issue.path[0] as Field;
    errors[field] ??=
      issue.code === 'custom'
        ? 'Your password cannot be your email address.'
        : mode === 'login' && field === 'password'
          ? 'Enter your password.'
          : HELP[field];
  }
  return errors;
}

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const signup = mode === 'signup';
  const user = useAuth((s) => s.user);
  const navigate = useNavigate();
  const form = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  const send = useMutation({
    mutationFn: (v: Values) => (signup ? postSignup(v) : postLogin(v)),
    onSuccess: async (auth) => {
      useAuth.getState().signIn(auth);
      queryClient.removeQueries({ queryKey: keys.myPredictions });
      await navigate('/', { replace: true });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') {
        show({ email: 'This email already has an account. Log in instead.' });
      }
    },
  });

  const show = (next: Errors) => {
    setErrors(next);
    const first = (['name', 'email', 'password'] as const).find((f) => next[f] !== undefined);
    if (first !== undefined) form.current?.querySelector<HTMLElement>(`#${first}`)?.focus();
  };
  const onSubmit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const text = (k: Field) => {
      const v = data.get(k);
      return typeof v === 'string' ? v : '';
    };
    const values = { name: text('name'), email: text('email'), password: text('password') };
    const found = validate(mode, values);
    show(found);
    if (Object.keys(found).length === 0) send.mutate(values);
  };

  if (user !== null) return <Navigate to="/" replace />;

  const field = (name: Field, label: string, type: string, autoComplete: string, hint?: string) => {
    const error = errors[name];
    const described = [
      error === undefined ? '' : `${name}-error`,
      hint === undefined ? '' : `${name}-hint`,
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <div>
        <label htmlFor={name} className="font-semibold">
          {label}
        </label>
        {hint !== undefined && (
          <p id={`${name}-hint`} className="text-sm text-muted">
            {hint}
          </p>
        )}
        <input
          id={name}
          name={name}
          type={type}
          autoComplete={autoComplete}
          aria-invalid={error !== undefined}
          aria-describedby={described === '' ? undefined : described}
          className={`mt-1 h-12 w-full rounded-md border-2 bg-surface px-3 ${error === undefined ? 'border-line' : 'border-ball-red'}`}
        />
        {error !== undefined && (
          <p id={`${name}-error`} className="mt-1 text-red-text">
            {error}
          </p>
        )}
      </div>
    );
  };

  const fieldError = send.error instanceof ApiError && send.error.code === 'EMAIL_TAKEN';
  return (
    <main className="mx-auto max-w-sm px-4 py-8">
      <Link to="/" className="btn -ml-4 text-sky">
        ← Back to the match
      </Link>
      <h1 className="score mt-4 text-4xl font-bold">
        {signup ? 'Join the match' : 'Welcome back'}
      </h1>
      <p className="mt-1 text-muted">
        {signup
          ? 'Predict every over and climb the leaderboard.'
          : 'Log in to make your predictions.'}
      </p>
      <form ref={form} noValidate onSubmit={onSubmit} className="mt-6 space-y-5">
        {signup && field('name', 'Name', 'text', 'nickname', 'Shown on the leaderboard.')}
        {field('email', 'Email', 'email', 'email')}
        {field(
          'password',
          'Password',
          'password',
          signup ? 'new-password' : 'current-password',
          signup ? 'At least 8 characters. Longer is safer.' : undefined,
        )}
        {send.isError && !fieldError && (
          <p role="alert" className="text-red-text">
            {messageOf(send.error)}
          </p>
        )}
        <button
          type="submit"
          disabled={send.isPending}
          className="btn w-full bg-text text-bg disabled:opacity-60"
        >
          {send.isPending ? 'One moment…' : signup ? 'Sign up' : 'Log in'}
        </button>
      </form>
      <p className="mt-6 text-muted">
        {signup ? 'Already have an account?' : 'New here?'}{' '}
        <Link to={signup ? '/login' : '/signup'} className="font-semibold text-sky underline">
          {signup ? 'Log in' : 'Sign up'}
        </Link>
      </p>
    </main>
  );
}
