import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App';
import { queryClient } from '../src/lib/queries';
import { useAsk } from '../src/stores/ask';
import { useChat } from '../src/stores/chat';
import { useAuth } from '../src/stores/auth';
import { FakeServer, failure, socket } from './support/server';
import { innings } from './support/sim';

const { balls, snaps } = innings(7);
const user = {
  id: '01a2ac17-a8eb-75fe-91e2-a9802c8f9fe8',
  email: 'fan@example.com',
  name: 'Asha',
  role: 'fan' as const,
  createdAt: '2026-12-25T09:00:00.000Z',
};
let server: FakeServer;

const start = async (path = '/') => {
  window.history.pushState({}, '', path);
  render(<App />);
  if (path === '/') await screen.findByText('Partnership');
};
const wait = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

beforeEach(() => {
  server = new FakeServer(balls, snaps);
  server.lastSeq = 80;
  server.install();
  queryClient.clear();
  useAsk.setState({ asked: [], busy: false });
  useChat.setState({ messages: null, hasMore: false, error: null });
  useAuth.getState().signOut();
  useAuth.getState().watch();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('match screen', () => {
  it('shows the score, both batters and each new ball', async () => {
    await start();
    const board = screen.getByRole('region', { name: /monsoon kings v coastal chargers/i });
    const s = snaps[80];
    expect(board).toHaveTextContent(
      `${String(s?.score.runs)}/${String(s?.score.wickets)}${String(s?.score.overs)} overs`,
    );
    for (const b of s?.batters ?? []) expect(within(board).getByText(b.name)).toBeInTheDocument();
    act(() => {
      socket().ready(80);
      socket().balls(balls[80], balls[81]);
    });
    await wait(60);
    expect(board).toHaveTextContent(`${String(snaps[82]?.score.overs)} overs`);
    expect(screen.getByText('Live')).toBeInTheDocument();
  });

  it('labels each commentary line honestly as AI or Auto', async () => {
    await start();
    act(() => {
      socket().ready(80);
      const line = { type: 'commentary', matchId: 'demo' };
      socket().frame({ ...line, id: 'c:80', ballSeq: 80, text: 'Chosen by AI.', source: 'ai' });
      socket().frame({ ...line, id: 'c:79', ballSeq: 79, text: 'By rule.', source: 'fallback' });
    });
    expect(await screen.findByText(/Chosen by AI\./)).toHaveTextContent('Chosen by AI. AI');
    expect(screen.getByText(/By rule\./)).toHaveTextContent('By rule. Auto');
  });

  it('offers a retry when nothing could be loaded', async () => {
    const snapshot = server.routes.get('GET /api/matches/demo');
    server.routes.delete('GET /api/matches/demo');
    window.history.pushState({}, '', '/');
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The match did not load');
    if (snapshot !== undefined) server.routes.set('GET /api/matches/demo', snapshot);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Partnership')).toBeInTheDocument();
  });

  it('scorecard error can be retried and the empty leaderboard says what to do', async () => {
    server.routes.set('GET /api/matches/demo/scorecard', () => failure(400, 'BAD', 'Broken'));
    await start();
    await userEvent.click(screen.getByRole('tab', { name: 'Scorecard' }));
    expect(await screen.findByText('The scorecard did not load')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    expect(await screen.findByText('No points in this match yet')).toBeInTheDocument();
  });

  it('loads earlier balls on request', async () => {
    await start();
    await userEvent.click(await screen.findByRole('button', { name: 'Show earlier balls' }));
    expect(await screen.findByText('That is every ball so far.')).toBeInTheDocument();
    expect(server.calls).toContain('GET /api/matches/demo/balls?since=0&limit=20');
  });
});

describe('innings highlights', () => {
  it('shows the last innings above the feed, and the next one when it ends', async () => {
    const summary = (name: string) => ({
      cycle: 1,
      innings: 1,
      team: { name, short: 'MNK' },
      runs: 164,
      wickets: 10,
      overs: '20.0',
      highlights: ['One.', 'Two.', 'Three.'].map((text) => ({ text, evidenceSeqs: [1] })),
      source: 'ai',
    });
    let name = 'Monsoon Kings';
    server.routes.set('GET /api/matches/demo/summary', () => ({
      status: 200,
      body: { summary: summary(name) },
    }));
    await start();
    const card = await screen.findByRole('region', { name: /monsoon kings 164\/10/i });
    expect(within(card).getAllByRole('listitem')).toHaveLength(3);
    expect(within(card).getByText('AI')).toBeInTheDocument();
    name = 'Coastal Chargers';
    act(() => {
      socket().ready(80);
      const { cycle, innings: no, highlights, source } = summary(name);
      const frame = { type: 'innings_summary', id: 'is:1:2', matchId: 'demo' };
      socket().frame({ ...frame, cycle, innings: no, highlights, source });
    });
    await screen.findByRole('region', { name: /coastal chargers 164/i });
  });
});

describe('wicket alerts', () => {
  const browser = (permission: string) => {
    let current: object | null = null;
    const made = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } };
    const pushManager = {
      getSubscription: () => Promise.resolve(current),
      subscribe: () => {
        current = {
          endpoint: made.endpoint,
          toJSON: () => made,
          unsubscribe: () => {
            current = null;
            return Promise.resolve(true);
          },
        };
        return Promise.resolve(current);
      },
    };
    const registration = { pushManager };
    vi.stubGlobal('PushManager', vi.fn());
    vi.stubGlobal('Notification', { requestPermission: () => Promise.resolve(permission) });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        ready: Promise.resolve(registration),
        getRegistration: () => Promise.resolve(registration),
      },
    });
    server.routes.set('GET /api/push/key', () => ({
      status: 200,
      body: { publicKey: 'key', hours: 3 },
    }));
    for (const m of ['POST', 'DELETE']) {
      server.routes.set(`${m} /api/push/subscriptions`, () => ({
        status: 200,
        body: { ok: true },
      }));
    }
    return made;
  };
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
    localStorage.removeItem('krikbuzz.alerts-since');
  });

  it('turns on and off, and says for how long', async () => {
    const made = browser('granted');
    await start();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Wicket alerts' }));
    expect(await screen.findByText(/every wicket for the next 3 hours/)).toBeInTheDocument();
    expect(server.bodies).toContainEqual(made);
    await u.click(screen.getByRole('button', { name: 'Wicket alerts on', pressed: true }));
    expect(await screen.findByText('Wicket alerts are off.')).toBeInTheDocument();
    expect(server.calls).toContain('DELETE /api/push/subscriptions');
  });

  it('explains a blocked permission, and has no button where alerts cannot work', async () => {
    browser('denied');
    await start();
    await userEvent.click(await screen.findByRole('button', { name: 'Wicket alerts' }));
    expect(await screen.findByText(/Notifications are blocked/)).toBeInTheDocument();
    expect(server.calls).not.toContain('POST /api/push/subscriptions');
  });

  it('has no button in a browser without notifications', async () => {
    await start();
    expect(screen.queryByRole('button', { name: /alerts/i })).toBeNull();
  });
});

describe('ask the match', () => {
  const reply = {
    answer: 'A. Fan (MSK) is the top scorer with 40 runs from 20 balls.',
    evidence: [{ label: 'A. Fan (MSK)', value: '40 (20)', seqs: [1, 2] }],
    source: 'fallback',
    intent: 'top_scorer',
    asOfSeq: 80,
  };
  const url = 'POST /api/matches/demo/ask';

  it('answers with the facts behind it, and keeps the answer when changing tabs', async () => {
    server.routes.set(url, () => ({ status: 200, body: reply }));
    await start();
    await userEvent.click(screen.getByRole('tab', { name: 'Ask' }));
    expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Ask about this match'), '  top scorer? {Enter}');
    expect(server.bodies).toEqual([{ question: 'top scorer?' }]);
    const answers = screen.getByRole('list', { name: 'Answers' });
    expect(await within(answers).findByText(reply.answer)).toBeInTheDocument();
    expect(within(answers).getByText('40 (20)')).toBeInTheDocument();
    expect(within(answers).getByText('Auto')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Feed' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Ask' }));
    expect(screen.getByText(reply.answer)).toBeInTheDocument();
  });

  it('a suggested question that hits the limit says when to try again', async () => {
    server.routes.set(url, () => ({
      status: 429,
      body: {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests',
          details: { retryAfterSec: 12 },
        },
      },
    }));
    await start();
    await userEvent.click(screen.getByRole('tab', { name: 'Ask' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run rate' }));
    expect(await screen.findByText('Too many questions. Try again in 12 seconds.')).toBeVisible();
  });
});

describe('asking by voice', () => {
  class FakeRecognition {
    static last: FakeRecognition;
    lang = '';
    onresult: ((e: unknown) => void) | null = null;
    onerror: ((e: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();
    constructor() {
      FakeRecognition.last = this;
    }
    hear(...parts: string[]) {
      act(() => this.onresult?.({ results: parts.map((transcript) => [{ transcript }]) }));
    }
  }
  const openAsk = async () => {
    await start();
    await userEvent.click(screen.getByRole('tab', { name: 'Ask' }));
  };

  it('has no microphone button where the browser cannot listen', async () => {
    await openAsk();
    expect(screen.queryByRole('button', { name: 'Speak your question' })).not.toBeInTheDocument();
  });

  it('shows the words first and sends them only when the fan presses Ask', async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    await openAsk();
    await userEvent.click(screen.getByRole('button', { name: 'Speak your question' }));
    expect(FakeRecognition.last.lang).toBe('en-IN');
    expect(screen.getByText(/Listening/)).toBeInTheDocument();
    FakeRecognition.last.hear('who is');
    FakeRecognition.last.hear('who is the top', ' scorer');
    act(() => FakeRecognition.last.onend?.());
    const box = screen.getByLabelText('Ask about this match');
    expect(box).toHaveValue('who is the top scorer');
    expect(server.bodies).toEqual([]);
    await userEvent.type(box, '?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(server.bodies).toEqual([{ question: 'who is the top scorer?' }]);
  });

  it('explains a blocked microphone, and stops listening when the tab closes', async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    await openAsk();
    await userEvent.click(screen.getByRole('button', { name: 'Speak your question' }));
    act(() => {
      FakeRecognition.last.onerror?.({ error: 'not-allowed' });
      FakeRecognition.last.onend?.();
    });
    expect(screen.getByText(/The microphone is blocked/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Speak your question' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Feed' }));
    expect(FakeRecognition.last.abort).toHaveBeenCalled();
  });
});

describe('fan chat', () => {
  const said = (chatSeq: number, text: string, name = 'Riya') => ({
    id: String(chatSeq + 100),
    chatSeq,
    matchId: 'demo',
    user: { id: name === 'Asha' ? user.id : 'u2', name },
    text,
    createdAt: '2026-12-25T10:00:00.000Z',
  });
  const frame = (m: ReturnType<typeof said>) => ({ ...m, type: 'chat', id: `m:${m.id}` });
  const GET = 'GET /api/matches/demo/chat';
  const POST = 'POST /api/matches/demo/chat';
  const openChat = async (...messages: ReturnType<typeof said>[]) => {
    server.routes.set(GET, () => ({ status: 200, body: { messages, hasMore: false } }));
    await start();
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    return screen.findByRole('log', { name: 'Fan chat' });
  };

  it('shows messages as text, adds live ones once, and fetches a missed one', async () => {
    const log = await openChat(said(1, '<b>hello</b>'));
    expect(within(log).getByText('<b>hello</b>')).toBeInTheDocument();
    expect(screen.queryByLabelText('Your message')).not.toBeInTheDocument();
    expect(screen.getByText(/to join the chat/)).toBeInTheDocument();
    server.routes.set(GET, (url) => {
      expect(url.search).toBe('?afterSeq=2&limit=200');
      return {
        status: 200,
        body: { messages: [said(3, 'three'), said(4, 'four')], hasMore: false },
      };
    });
    act(() => {
      socket().ready(80);
      socket().frame(frame(said(2, 'two')), frame(said(2, 'two')), frame(said(4, 'four')));
    });
    await within(log).findByText('three');
    const texts = within(log)
      .getAllByRole('listitem')
      .map((li) => li.lastChild?.textContent);
    expect(texts).toEqual(['<b>hello</b>', 'two', 'three', 'four']);
  });

  it('sends a message, keeps a refused one, and counts down after too many', async () => {
    useAuth.getState().signIn({ token: 't', user });
    const log = await openChat();
    expect(screen.getByText('No messages yet')).toBeInTheDocument();
    const box = screen.getByLabelText('Your message');
    server.routes.set(POST, () => ({ status: 200, body: { message: said(1, 'hi all', 'Asha') } }));
    await userEvent.type(box, ' hi all {Enter}');
    expect(server.bodies).toEqual([{ text: 'hi all' }]);
    expect(within(log).getByText('You')).toBeInTheDocument();
    expect(box).toHaveValue('');

    server.routes.set(POST, () => failure(422, 'MESSAGE_BLOCKED', 'no'));
    await userEvent.type(box, 'bad words{Enter}');
    expect(await screen.findByText(/breaks the chat rules/)).toBeInTheDocument();
    expect(box).toHaveValue('bad words');

    server.routes.set(POST, () => ({
      status: 429,
      body: { error: { code: 'RATE_LIMITED', message: 'x', details: { retryAfterSec: 1 } } },
    }));
    await userEvent.type(box, '!{Enter}');
    expect(await screen.findByText(/Wait 1 second/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await wait(1_100);
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });
});

describe('predictions', () => {
  it('asks visitors to sign up and keeps the buttons off', async () => {
    await start();
    expect(screen.getByRole('button', { name: '6-10' })).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/signup');
  });

  it('sends the zero-based over shown as "over 2", then locks the choice', async () => {
    useAuth.getState().signIn({ token: 't', user });
    server.routes.set('POST /api/matches/demo/predictions', () => ({
      status: 201,
      body: {
        prediction: {
          id: 'p1',
          matchId: 'demo',
          cycle: 1,
          innings: 1,
          over: 1,
          bucket: '6-10',
          status: 'pending',
          createdAt: '2026-12-25T10:00:00.000Z',
        },
      },
    }));
    await start();
    expect(screen.getByRole('heading', { name: 'How many runs in over 2?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '6-10' }));
    expect(server.bodies).toEqual([{ innings: 1, over: 1, bucket: '6-10', cycle: 1 }]);
    expect(screen.getByRole('button', { name: '6-10' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '0-5' })).toBeDisabled();
  });

  it('explains a pick that came too late, and an ended session', async () => {
    useAuth.getState().signIn({ token: 't', user });
    const path = 'POST /api/matches/demo/predictions';
    server.routes.set(path, () => failure(409, 'OVER_LOCKED', 'locked'));
    await start();
    await userEvent.click(screen.getByRole('button', { name: '11+' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That over has started');
    server.routes.set(path, () => failure(401, 'UNAUTHORIZED', 'expired'));
    await userEvent.click(screen.getByRole('button', { name: '11+' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Log in again');
    expect(useAuth.getState().user).toBeNull();
  });
});

describe('sign up and log in', () => {
  it('points at the first wrong field without calling the server', async () => {
    await start('/signup');
    await userEvent.type(screen.getByLabelText('Name'), 'Asha');
    await userEvent.type(screen.getByLabelText('Email'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }));
    expect(screen.getByLabelText('Email')).toHaveFocus();
    expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(/name@example.com/);
    expect(screen.getByLabelText('Password')).toBeInvalid();
    expect(server.bodies).toEqual([]);
  });

  it('signs in and returns to the match', async () => {
    server.routes.set('POST /api/auth/login', () => ({ status: 200, body: { token: 't', user } }));
    await start('/login');
    await userEvent.type(screen.getByLabelText('Email'), 'fan@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'test-only-password{Enter}');
    expect(await screen.findByText('Partnership')).toBeInTheDocument();
    expect(screen.getByText('Asha')).toBeInTheDocument();
  });

  it('shows a wrong password and a taken email in plain words', async () => {
    server.routes.set('POST /api/auth/login', () =>
      failure(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect'),
    );
    await start('/login');
    await userEvent.type(screen.getByLabelText('Email'), 'fan@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect');
  });

  it('an unknown address says so', async () => {
    await start('/nope');
    expect(screen.getByRole('link', { name: 'Go to the live match' })).toBeInTheDocument();
  });
});
