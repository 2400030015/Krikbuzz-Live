import { useRef, useState, type SubmitEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, Navigate, useNavigate } from 'react-router';
import { LoginBodySchema, SignupBodySchema, type AuthResponse } from '@krikbuzz/shared';
import { GoogleButton } from '../components/GoogleButton';
import { Mark } from '../components/icons';
import { LiveTeaser } from '../components/LiveTeaser';
import { ApiError, messageOf } from '../lib/api';
import { keys, postGoogle, postLogin, postSignup, queryClient } from '../lib/queries';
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

/** A new fan account for each visitor, so demo users never share predictions or chat limits. */
const signUpDemo = () => {
  const id = crypto.randomUUID();
  return postSignup({
    name: `Demo fan ${id.slice(0, 4).toUpperCase()}`,
    email: `demo-${id}@krikbuzz.example`,
    password: `${crypto.randomUUID()}${crypto.randomUUID()}`,
  });
};

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const signup = mode === 'signup';
  const user = useAuth((s) => s.user);
  const navigate = useNavigate();
  const form = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  const enter = async (auth: AuthResponse) => {
    useAuth.getState().signIn(auth);
    queryClient.removeQueries({ queryKey: keys.myPredictions });
    await navigate('/', { replace: true });
  };
  const google = useMutation({ mutationFn: postGoogle, onSuccess: enter });
  const demo = useMutation({ mutationFn: signUpDemo, onSuccess: enter });
  const send = useMutation({
    mutationFn: (v: Values) => (signup ? postSignup(v) : postLogin(v)),
    onSuccess: enter,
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
    if (Object.keys(found).length === 0) {
      google.reset();
      send.mutate(values);
    }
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
    <main className="mx-auto grid min-h-dvh max-w-6xl content-start gap-6 px-4 py-5 lg:grid-cols-[minmax(0,1fr)_26rem] lg:grid-rows-[auto_1fr] lg:content-stretch lg:gap-x-14 lg:py-8">
      <p className="score flex items-center gap-2 text-3xl font-semibold lg:col-span-2">
        <Mark />
        <span className="pt-1">Krikbuzz</span>
      </p>
      <LiveTeaser />
      <div className="w-full max-w-sm justify-self-center lg:max-w-none lg:self-center">
        <h1 className="score text-5xl font-semibold">
          {signup ? 'Join the match' : 'Welcome back'}
        </h1>
        <p className="mt-1 text-muted">
          {signup
            ? 'Predict every over and climb the leaderboard.'
            : 'Log in to predict, chat and follow every ball.'}
        </p>
        <GoogleButton
          signup={signup}
          onCredential={(credential) => {
            send.reset();
            google.mutate(credential);
          }}
        />
        {google.isPending && (
          <p role="status" className="mt-3">
            Signing you in…
          </p>
        )}
        {google.isError && (
          <p role="alert" className="mt-3 text-red-text">
            {messageOf(google.error)}
          </p>
        )}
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
            className="btn btn-main w-full disabled:opacity-60"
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
        <section aria-labelledby="demo" className="mt-6 border-t border-line pt-5">
          <h2 id="demo" className="text-lg font-semibold">
            Look around without logging in
          </h2>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={demo.isPending}
              onClick={() => {
                demo.mutate();
              }}
              className="btn border-2 border-line bg-surface px-2 enabled:hover:border-gold disabled:opacity-60"
            >
              {demo.isPending ? 'Opening…' : 'Demo user'}
            </button>
            <Link
              to="/demo/admin"
              className="btn border-2 border-line bg-surface px-2 hover:border-gold"
            >
              Demo admin
            </Link>
          </div>
          {demo.isError && (
            <p role="alert" className="mt-3 text-red-text">
              {messageOf(demo.error)}
            </p>
          )}
          <Link
            to="/"
            onClick={() => {
              useAuth.getState().watch();
            }}
            className="btn mt-1 -ml-4 text-muted underline"
          >
            Just watch, without an account
          </Link>
        </section>
      </div>
    </main>
  );
}
