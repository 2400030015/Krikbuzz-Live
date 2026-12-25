import { useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Link } from 'react-router';
import { CHAT_MAX, type ChatMessage } from '@krikbuzz/shared';
import { ApiError, messageOf } from '../lib/api';
import { plural, time } from '../lib/format';
import { postChat } from '../lib/queries';
import { MATCH_ID } from '../live/match-id';
import { useAuth } from '../stores/auth';
import { useChat } from '../stores/chat';
import { Empty, Failed, Loading } from './states';

function Message({ m, mine }: { m: ChatMessage; mine: boolean }) {
  return (
    <li
      className={`mx-3 my-2 w-fit max-w-[85%] rounded-xl px-3 py-2 ${mine ? 'ml-auto rounded-br-xs bg-[#0f4335] text-[#f6f3e6]' : 'rounded-bl-xs bg-surface-2'}`}
    >
      <p className="flex items-baseline gap-2">
        <span className="min-w-0 truncate font-semibold">{mine ? 'You' : m.user.name}</span>
        <time
          dateTime={m.createdAt}
          className={`shrink-0 text-sm ${mine ? 'text-[#bcd3c7]' : 'text-muted'}`}
        >
          {time(m.createdAt)}
        </time>
      </p>
      <p className="break-words">{m.text}</p>
    </li>
  );
}

function Composer({ online }: { online: boolean }) {
  const add = useChat((s) => s.add);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  // Sending the same text again after a lost reply must not post it twice.
  const attempt = useRef<{ text: string; key: string } | null>(null);

  useEffect(() => {
    if (wait === 0) return;
    const t = setTimeout(() => {
      setWait(wait - 1);
    }, 1_000);
    return () => {
      clearTimeout(t);
    };
  }, [wait]);

  const clean = text.trim();
  const ready = clean !== '' && !sending && online && wait === 0;
  const submit = async (e: SyntheticEvent) => {
    e.preventDefault();
    if (!ready) return;
    if (attempt.current?.text !== clean)
      attempt.current = { text: clean, key: crypto.randomUUID() };
    setSending(true);
    setError(null);
    try {
      add(await postChat(MATCH_ID, { text: clean }, attempt.current.key));
      attempt.current = null;
      setText('');
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 429 && err instanceof ApiError) {
        setWait(Math.max(1, Number(err.details.retryAfterSec) || 10));
      } else if (status === 422) {
        setError('Not posted. That message breaks the chat rules.');
      } else if (status === 401) {
        setError('Your session ended. Log in again to chat.');
      } else setError(messageOf(err));
    } finally {
      setSending(false);
    }
  };

  const left = CHAT_MAX - text.length;
  return (
    <form
      onSubmit={(e) => {
        void submit(e);
      }}
      className="border-t border-line p-3"
    >
      <div className="flex gap-2">
        <input
          aria-label="Your message"
          aria-describedby="chat-help"
          value={text}
          maxLength={CHAT_MAX}
          autoComplete="off"
          enterKeyHint="send"
          placeholder="Say something about the match"
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          className="min-h-11 min-w-0 flex-1 rounded-[10px] border border-line bg-bg px-3"
        />
        <button type="submit" disabled={!ready} className="btn btn-main disabled:opacity-50">
          Send
        </button>
      </div>
      <div id="chat-help" role="status" className="text-sm">
        {wait > 0 ? (
          <p className="mt-2 text-warn">You are sending too fast. Wait {plural(wait, 'second')}.</p>
        ) : error !== null ? (
          <p className="mt-2 text-red-text">{error}</p>
        ) : !online ? (
          <p className="mt-2 text-warn">You are offline. Send it when you reconnect.</p>
        ) : (
          left <= 60 && <p className="mt-2 text-muted">{plural(left, 'letter')} left</p>
        )}
      </div>
    </form>
  );
}

export function ChatView({ online }: { online: boolean }) {
  const { messages, hasMore, error, open, loadEarlier } = useChat();
  const user = useAuth((s) => s.user);
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [unseen, setUnseen] = useState(false);
  const [loading, setLoading] = useState(false);
  const last = messages?.at(-1);

  useEffect(() => {
    void open();
  }, [open]);

  const toEnd = () => {
    if (box.current !== null) box.current.scrollTop = box.current.scrollHeight;
    setUnseen(false);
  };
  // Follow new messages, but never pull someone away from what they are reading.
  useLayoutEffect(() => {
    if (last === undefined) return;
    if (atEnd.current || last.user.id === user?.id) toEnd();
    else setUnseen(true);
  }, [last, user?.id]);

  const earlier = async () => {
    const el = box.current;
    const fromEnd = el === null ? 0 : el.scrollHeight - el.scrollTop;
    setLoading(true);
    await loadEarlier().catch(() => undefined);
    setLoading(false);
    requestAnimationFrame(() => {
      if (el !== null) el.scrollTop = el.scrollHeight - fromEnd;
    });
  };

  if (messages === null) {
    return error === null ? (
      <Loading label="Loading chat" />
    ) : (
      <Failed title="The chat did not load" message={error} onRetry={() => void open()} />
    );
  }
  return (
    <div className="relative flex h-[calc(100dvh-9.5rem)] flex-col lg:h-[70vh]">
      <div
        ref={box}
        tabIndex={0}
        role="log"
        aria-label="Fan chat"
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          if (atEnd.current) setUnseen(false);
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain -outline-offset-2"
      >
        {messages.length === 0 ? (
          <Empty title="No messages yet">Say hello and start the chat.</Empty>
        ) : (
          <>
            {hasMore && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void earlier()}
                className="btn w-full text-sky"
              >
                {loading ? 'Loading…' : 'Show earlier messages'}
              </button>
            )}
            <ul className="py-2">
              {messages.map((m) => (
                <Message key={m.id} m={m} mine={m.user.id === user?.id} />
              ))}
            </ul>
          </>
        )}
      </div>
      {unseen && (
        <button
          type="button"
          onClick={toEnd}
          className="btn absolute bottom-20 left-1/2 -translate-x-1/2 bg-sky text-bg"
        >
          New messages
        </button>
      )}
      {user === null ? (
        <p className="border-t border-line p-4">
          <Link to="/signup" className="font-semibold text-sky underline">
            Sign up
          </Link>{' '}
          or{' '}
          <Link to="/login" className="font-semibold text-sky underline">
            log in
          </Link>{' '}
          to join the chat.
        </p>
      ) : (
        <Composer online={online} />
      )}
    </div>
  );
}
