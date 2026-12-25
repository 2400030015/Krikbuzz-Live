import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App';
import { queryClient } from '../src/lib/queries';
import { useAuth } from '../src/stores/auth';
import { FakeServer, failure } from './support/server';
import { innings } from './support/sim';

vi.mock('../src/intro/scene', () => ({
  createFilm: () => ({
    render: () => undefined,
    resize: () => undefined,
    dispose: () => undefined,
  }),
}));

const { balls, snaps } = innings(7);
const user = {
  id: '01a2ac17-a8eb-75fe-91e2-a9802c8f9fe8',
  email: 'fan@example.com',
  name: 'Asha',
  role: 'fan' as const,
  createdAt: '2026-12-25T09:00:00.000Z',
};
const CLIENT = '1-a.apps.googleusercontent.com';
let server: FakeServer;

beforeEach(() => {
  server = new FakeServer(balls, snaps);
  server.lastSeq = 80;
  server.install();
  queryClient.clear();
  useAuth.getState().signOut();
  window.history.pushState({}, '', '/');
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete window.google;
  document.head.querySelectorAll('script').forEach((s) => {
    s.remove();
  });
});

describe('opening the site', () => {
  it('asks to log in first, with the live score beside the form', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    const s = snaps[80]?.score;
    expect(
      await screen.findByText(`${String(s?.runs)} for ${String(s?.wickets)} after`, {
        exact: false,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('or with your email')).toBeNull(); // Google is not set up here
  });

  it('lets someone just watch, and asks again after logging out', async () => {
    render(<App />);
    await userEvent.click(await screen.findByRole('link', { name: /just watch/i }));
    expect(await screen.findByText('Partnership')).toBeInTheDocument();
    act(() => {
      useAuth.getState().signOut();
    });
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
  });

  it('opens the match at once for a signed-in fan', async () => {
    useAuth.getState().signIn({ token: 't', user });
    render(<App />);
    expect(await screen.findByText('Partnership')).toBeInTheDocument();
  });

  it('signs in with Google, and explains an address that has a password', async () => {
    let choose: (r: { credential: string }) => void = () => undefined;
    window.google = {
      accounts: {
        id: {
          initialize: (o) => {
            choose = o.callback;
          },
          renderButton: (el) => {
            el.append('Google button');
          },
        },
      },
    };
    server.routes.set('GET /api/auth/google', () => ({ status: 200, body: { clientId: CLIENT } }));
    server.routes.set('POST /api/auth/google', () => failure(409, 'EMAIL_TAKEN', 'Use password.'));
    render(<App />);
    await waitFor(() => {
      expect(document.head.querySelector('script[src*="accounts.google.com"]')).not.toBeNull();
    });
    act(() => {
      document.head.querySelector('script')?.dispatchEvent(new Event('load'));
    });
    expect(await screen.findByText('Google button')).toBeInTheDocument();
    act(() => {
      choose({ credential: 'signed-by-google' });
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Use password.');
    server.routes.set('POST /api/auth/google', () => ({ status: 200, body: { token: 't', user } }));
    act(() => {
      choose({ credential: 'signed-by-google' });
    });
    expect(await screen.findByText('Partnership')).toBeInTheDocument();
    expect(server.bodies).toContainEqual({ credential: 'signed-by-google' });
  });
});

describe('the opening film', () => {
  const motion = (reduce: boolean) => {
    sessionStorage.removeItem('krikbuzz.intro');
    vi.stubGlobal('matchMedia', () => ({ matches: reduce }));
  };

  it('plays once, holds the page behind it, and can be skipped', async () => {
    motion(false);
    const first = render(<App />);
    expect(screen.getByRole('button', { name: 'Skip intro' })).toBeInTheDocument();
    expect(document.querySelector('[inert]')).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Skip intro' })).toBeNull();
    });
    expect(document.querySelector('[inert]')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    first.unmount();
    render(<App />);
    expect(screen.queryByRole('button', { name: 'Skip intro' })).toBeNull();
  });

  it('stays away from people who asked for less motion', () => {
    motion(true);
    render(<App />);
    expect(screen.queryByRole('button', { name: 'Skip intro' })).toBeNull();
  });
});
