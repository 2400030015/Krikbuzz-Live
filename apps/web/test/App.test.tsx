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

  it('makes a fresh fan account for a demo user in one tap', async () => {
    server.routes.set('POST /api/auth/signup', () => ({ status: 200, body: { token: 't', user } }));
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Demo user' }));
    expect(await screen.findByText('Partnership')).toBeInTheDocument();
    expect(useAuth.getState().user?.role).toBe('fan');
    expect(JSON.stringify(server.bodies)).toMatch(/"email":"demo-[^"]+@krikbuzz\.example"/);
  });

  it('opens the demo admin without an account, and never touches the real match', async () => {
    render(<App />);
    await userEvent.click(await screen.findByRole('link', { name: 'Demo admin' }));
    expect(await screen.findByText(/practice match/i)).toBeInTheDocument();
    const score = () => Number(/(\d+)\/\d+/.exec(document.body.textContent)?.[1]);
    const before = score();
    await userEvent.click(screen.getByRole('button', { name: 'Six' }));
    expect(await screen.findByText(/bowled: Six/)).toBeInTheDocument();
    expect(score()).toBe(before + 6);
    expect(server.calls.join()).not.toContain('simulate');
    expect(server.calls.join()).not.toContain('/api/admin');
    expect(useAuth.getState().user).toBeNull();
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

describe('the admin page', () => {
  const diagnostics = {
    ai: { paused: false, budget: { requests: { used: 3, limit: 250 } } },
    commentaryLast30Min: { ai: 2, fallback: 40 },
    waitingJobs: 0,
  };

  it('turns fans and visitors away, and fans see no link to it', async () => {
    window.history.pushState({}, '', '/admin');
    const visitor = render(<App />);
    expect(screen.getByText(/log in with an admin account/i)).toBeInTheDocument();
    visitor.unmount();
    useAuth.getState().signIn({ token: 't', user });
    const fan = render(<App />);
    expect(screen.getByText('You are logged in as a fan.')).toBeInTheDocument();
    fan.unmount();
    window.history.pushState({}, '', '/');
    render(<App />);
    await screen.findByText('Partnership');
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
    expect(server.calls.join()).not.toContain('/api/admin');
  });

  it('lets an admin bowl a chosen ball, and shows why one is refused', async () => {
    useAuth.getState().signIn({ token: 't', user: { ...user, role: 'admin' } });
    server.routes.set('GET /api/admin/diagnostics', () => ({ status: 200, body: diagnostics }));
    server.routes.set('POST /api/matches/demo/simulate', () => ({
      status: 200,
      body: { balls: [balls[80]], score: snaps[81]?.score },
    }));
    render(<App />);
    await userEvent.click(await screen.findByRole('link', { name: 'Admin' }));
    expect(await screen.findByText('3 of 250')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Six' }));
    expect(await screen.findByText(/Ball 81 bowled/)).toBeInTheDocument();
    expect(server.bodies).toContainEqual({ count: 1, outcome: '6' });
    server.routes.set('POST /api/matches/demo/simulate', () =>
      failure(409, 'OUTCOME_NOT_ALLOWED', 'Only a run out is possible on a free hit'),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Wicket' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only a run out');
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
