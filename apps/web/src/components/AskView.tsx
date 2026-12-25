import { useRef, useState, type SyntheticEvent } from 'react';
import { clock } from '../lib/format';
import { useSpeech } from '../lib/speech';
import { useAsk, type Asked } from '../stores/ask';
import { SourceLabel } from './SourceLabel';
import { Skeleton } from './states';

const SUGGESTIONS = [
  ['Top scorer', 'Who is the top scorer?'],
  ['Run rate', 'What is the run rate?'],
  ['Wickets', 'Who has the most wickets?'],
  ['Sixes', 'Who hit the most sixes?'],
  ['Last over', 'What happened in the last over?'],
  ['Runs needed', 'How many runs are needed?'],
] as const;

function Entry({ item }: { item: Asked }) {
  const { reply, error } = item;
  return (
    <li className="border-t border-line px-4 py-3">
      <p className="break-words text-muted">{item.question}</p>
      {reply === null && error === null && <Skeleton className="mt-2 h-6 w-3/4" />}
      {error !== null && <p className="mt-1 text-warn">{error}</p>}
      {reply !== null && (
        <>
          <p className="mt-1 text-lg">{reply.answer}</p>
          {reply.evidence.length > 0 && (
            <dl className="mt-2 flex flex-wrap gap-2">
              {reply.evidence.map((e) => (
                <div key={e.label} className="rounded-md bg-surface-2 px-2 py-1">
                  <dt className="text-sm text-muted">{e.label}</dt>
                  <dd className="score text-lg">{e.value}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="mt-2 text-sm text-muted">
            From the match at {clock(item.at)}{' '}
            <SourceLabel
              source={reply.source}
              title={
                reply.source === 'ai'
                  ? 'AI understood the question, the answer is from the match'
                  : 'Understood without AI, the answer is from the match'
              }
            />
          </p>
        </>
      )}
    </li>
  );
}

function MicIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-6 fill-none stroke-current stroke-2"
    >
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" strokeLinecap="round" />
    </svg>
  );
}

export function AskView({ online }: { online: boolean }) {
  const { asked, busy, ask } = useAsk();
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const voice = useSpeech((heard) => {
    setText(heard.slice(0, 300));
  });
  const send = (question: string) => {
    if (busy || !online || question === '') return;
    voice.cancel();
    setText('');
    void ask(question);
  };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    send(text.trim());
  };

  return (
    <div>
      <form onSubmit={submit} className="p-4">
        <label htmlFor="question" className="font-semibold">
          Ask about this match
        </label>
        <div className="mt-2 flex gap-2">
          <input
            ref={input}
            id="question"
            value={text}
            maxLength={300}
            autoComplete="off"
            enterKeyHint="send"
            placeholder="Who is the top scorer?"
            onChange={(e) => {
              setText(e.target.value);
            }}
            className="min-h-11 min-w-0 flex-1 rounded-md border border-line bg-bg px-3"
          />
          {voice.supported && (
            <button
              type="button"
              aria-label={voice.listening ? 'Stop listening' : 'Speak your question'}
              aria-pressed={voice.listening}
              disabled={busy || !online}
              onClick={() => {
                if (voice.listening) voice.stop();
                else voice.start();
                input.current?.focus({ preventScroll: true });
              }}
              className={`btn px-3 disabled:opacity-50 ${voice.listening ? 'listening bg-ball-red text-white' : 'border border-line'}`}
            >
              <MicIcon />
            </button>
          )}
          <button
            type="submit"
            disabled={busy || !online || text.trim() === ''}
            className="btn bg-text text-bg disabled:opacity-50"
          >
            Ask
          </button>
        </div>
        <p role="status" className="text-sm">
          {voice.listening ? (
            <span className="mt-2 block text-muted">
              Listening. Check the words, then press Ask.
            </span>
          ) : (
            voice.problem !== null && <span className="mt-2 block text-warn">{voice.problem}</span>
          )}
        </p>
        {!online && (
          <p className="mt-2 text-warn">You are offline. Ask again when you reconnect.</p>
        )}
        <ul aria-label="Suggested questions" className="mt-3 flex flex-wrap gap-2">
          {SUGGESTIONS.map(([label, question]) => (
            <li key={label}>
              <button
                type="button"
                disabled={busy || !online}
                onClick={() => {
                  send(question);
                }}
                className="min-h-11 rounded-full border border-line px-3 text-left disabled:opacity-50"
              >
                {label}
              </button>
            </li>
          ))}
        </ul>
      </form>
      <ul aria-label="Answers" aria-live="polite" aria-busy={busy}>
        {asked.map((a) => (
          <Entry key={a.id} item={a} />
        ))}
      </ul>
    </div>
  );
}
