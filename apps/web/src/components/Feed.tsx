import { useMemo, useState } from 'react';
import type { BallDTO } from '@krikbuzz/shared';
import { happened, plural } from '../lib/format';
import { live } from '../live/store';
import { BallChip } from './BallChip';
import { Empty } from './states';

interface OverGroup {
  key: string;
  last: BallDTO;
  balls: BallDTO[]; // newest first
  whole: boolean;
}

export function groupByOver(newestFirst: BallDTO[]): OverGroup[] {
  const groups: OverGroup[] = [];
  for (const b of newestFirst) {
    const key = `${String(b.cycle)}-${String(b.innings)}-${String(b.over)}`;
    const g = groups.at(-1);
    if (g?.key === key) g.balls.push(b);
    else groups.push({ key, last: b, balls: [b], whole: false });
  }
  for (const g of groups) g.whole = g.balls.at(-1)?.deliveryInOver === 1;
  return groups;
}

const PAGE = 60;

const BIG: Partial<Record<string, string>> = {
  W: 'border-l-ball-red',
  six: 'border-l-gold',
  four: 'border-l-turf-text',
};

/** Says honestly whether the AI chose the line or the ready-made rules did. */
function SourceLabel({ source }: { source: 'ai' | 'fallback' }) {
  const ai = source === 'ai';
  return (
    <span
      title={ai ? 'Line chosen by AI, numbers from the match' : 'Ready-made line, no AI used'}
      className={`inline-block rounded border px-1 align-[1px] text-xs font-semibold ${ai ? 'border-sky text-sky' : 'border-line text-muted'}`}
    >
      {ai ? 'AI' : 'Auto'}
    </span>
  );
}

function Delivery({ ball }: { ball: BallDTO }) {
  const kind = ball.wicket !== null ? 'W' : (ball.boundary ?? '');
  const big = BIG[kind];
  return (
    <li
      className={`arrive flex items-start gap-3 border-l-4 px-3 py-2 ${big ?? 'border-l-transparent'}`}
    >
      <span className="score w-10 shrink-0 pt-1 text-lg text-muted">{ball.label}</span>
      <BallChip ball={ball} />
      <div className="min-w-0">
        <p className={big === undefined ? '' : 'font-semibold'}>{happened(ball)}</p>
        <p className="text-sm text-muted">
          {ball.bowler.name} to {ball.batter.name}
        </p>
        {ball.commentary !== null && (
          <p className="mt-1">
            {ball.commentary.text} <SourceLabel source={ball.commentary.source} />
          </p>
        )}
      </div>
    </li>
  );
}

export function Feed({ feed }: { feed: BallDTO[] }) {
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const groups = useMemo(() => groupByOver(feed.slice(-shown).reverse()), [feed, shown]);

  if (feed.length === 0) {
    return <Empty title="First ball coming up">Every delivery appears here as it is bowled.</Empty>;
  }
  const atStart = feed[0]?.seq === 1 && shown >= feed.length;
  const earlier = async () => {
    setFailed(false);
    if (shown + PAGE > feed.length && feed[0]?.seq !== 1) {
      setBusy(true);
      try {
        await live.loadEarlier();
      } catch {
        setFailed(true);
        return;
      } finally {
        setBusy(false);
      }
    }
    setShown((n) => n + PAGE);
  };
  return (
    <div>
      {groups.map((g) => (
        <section key={g.key} aria-label={`Over ${String(g.last.overNumber)}`}>
          <h3 className="flex items-baseline justify-between gap-3 bg-surface-2 px-4 py-1.5 text-sm">
            <span className="font-semibold">
              Over {g.last.overNumber}
              {g.whole && (
                <span className="font-normal text-muted">
                  {' '}
                  ·{' '}
                  {plural(
                    g.balls.reduce((n, b) => n + b.runs.total, 0),
                    'run',
                  )}
                </span>
              )}
            </span>
            <span className="score text-base font-semibold">
              {g.last.score.runs}/{g.last.score.wickets}
            </span>
          </h3>
          <ol className="divide-y divide-line">
            {g.balls.map((b) => (
              <Delivery key={b.seq} ball={b} />
            ))}
          </ol>
        </section>
      ))}
      <div className="p-4 text-center">
        {failed && (
          <p role="alert" className="mb-2 text-red-text">
            Earlier balls did not load. Check your connection and try again.
          </p>
        )}
        {atStart ? (
          <p className="text-muted">That is every ball so far.</p>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void earlier()}
            className="btn border border-line disabled:opacity-60"
          >
            {busy ? 'Loading earlier balls…' : 'Show earlier balls'}
          </button>
        )}
      </div>
    </div>
  );
}
