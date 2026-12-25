import { useEffect, useRef, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { Announcer } from '../components/Announcer';
import { AskView } from '../components/AskView';
import { ChatView } from '../components/ChatView';
import { Extras } from '../components/Extras';
import { Feed } from '../components/Feed';
import { AskIcon, BallIcon, CardIcon, ChatIcon, RanksIcon } from '../components/icons';
import { Highlights } from '../components/Highlights';
import { Header } from '../components/Header';
import { LeaderboardView } from '../components/LeaderboardView';
import { PredictPanel } from '../components/PredictPanel';
import { Scoreboard } from '../components/Scoreboard';
import { ScorecardView } from '../components/ScorecardView';
import { Failed, Skeleton } from '../components/states';
import { lastUpdated } from '../lib/format';
import { live, useLive, useLiveConnection } from '../live/store';

function MatchSkeleton() {
  return (
    <div role="status" className="grid gap-4 lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]">
      <span className="sr-only">Loading the live match</span>
      <div className="space-y-4">
        <div className="card space-y-4 p-4">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-16 w-1/2" />
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-9" />
          <Skeleton className="h-24" />
        </div>
        <Skeleton className="h-32" />
      </div>
      <Skeleton className="h-96" />
    </div>
  );
}

const TABS = [
  ['feed', 'Feed', BallIcon],
  ['card', 'Scorecard', CardIcon],
  ['chat', 'Chat', ChatIcon],
  ['board', 'Leaderboard', RanksIcon],
  ['ask', 'Ask', AskIcon],
] as const;

/** True once the scoreboard has been scrolled away, so the header can show the score. */
function useScrolledPast() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (target === null || typeof IntersectionObserver === 'undefined') return;
    const o = new IntersectionObserver(
      ([e]) => {
        setPast(e !== undefined && !e.isIntersecting && e.boundingClientRect.top < 0);
      },
      { rootMargin: '-56px 0px 0px' },
    );
    o.observe(target);
    return () => {
      o.disconnect();
    };
  }, [target]);
  return { setTarget, past };
}

export function MatchPage() {
  useLiveConnection();
  const { match, error, status, notice, updatedAt, saved } = useLive();
  const offline = status === 'offline' || saved;

  const { setTarget, past } = useScrolledPast();
  const details = useRef<HTMLDivElement>(null);
  /** On a phone the tabs are at the bottom of the screen and their content can be far below. */
  const showDetails = () => {
    if (typeof matchMedia === 'undefined' || matchMedia('(min-width: 64rem)').matches) return;
    requestAnimationFrame(() => details.current?.scrollIntoView({ block: 'start' }));
  };

  return (
    <>
      <a
        href="#main"
        className="btn absolute top-2 left-2 z-20 -translate-y-20 btn-main focus:translate-y-0"
      >
        Skip to the match
      </a>
      <Header compact={past} />
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto max-w-6xl px-3 pt-3 pb-24 outline-none sm:px-4 lg:pb-6"
      >
        <h1 className="sr-only">Krikbuzz Live</h1>
        {match === null ? (
          error !== null ? (
            <div className="card">
              <Failed title="The match did not load" message={error} onRetry={live.retry} />
            </div>
          ) : (
            <MatchSkeleton />
          )
        ) : (
          <>
            {notice !== null && (
              <div
                role="status"
                className="arrive card mb-3 flex items-center justify-between gap-3 border-gold py-1 pl-4"
              >
                <p className="font-semibold">{notice}</p>
                <button type="button" onClick={live.dismissNotice} className="btn text-muted">
                  Close
                </button>
              </div>
            )}
            {offline && (
              <p role="status" className="mb-3 rounded-md border border-warn px-4 py-2 text-warn">
                Offline{updatedAt !== null && `, last updated at ${lastUpdated(updatedAt)}`}. The
                score will catch up when you reconnect.
              </p>
            )}
            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]">
              <div className="space-y-3 lg:sticky lg:top-17">
                <div ref={setTarget}>
                  <Scoreboard
                    board={match.board}
                    feed={match.feed}
                    stale={offline || status === 'reconnecting'}
                  />
                </div>
                <PredictPanel eligible={match.eligible} online={!offline} />
                <Extras />
              </div>
              <Tabs.Root
                ref={details}
                defaultValue="feed"
                onValueChange={showDetails}
                className="card overflow-hidden"
              >
                <Tabs.List
                  aria-label="Match details"
                  className="fixed inset-x-0 bottom-0 z-10 flex border-t border-line bg-surface px-1 pb-[env(safe-area-inset-bottom)] lg:static lg:border-t-0 lg:border-b lg:px-3"
                >
                  {TABS.map(([value, label, Icon]) => (
                    <Tabs.Trigger
                      key={value}
                      value={value}
                      className="flex min-h-15 flex-1 flex-col items-center justify-center gap-0.5 border-t-3 border-transparent text-xs font-semibold whitespace-nowrap text-muted -outline-offset-4 focus-visible:rounded-xl focus-visible:outline-2 data-[state=active]:border-gold data-[state=active]:text-text lg:min-h-13 lg:flex-none lg:flex-row lg:gap-2 lg:border-t-0 lg:border-b-3 lg:px-4 lg:text-base"
                    >
                      <Icon />
                      {label}
                    </Tabs.Trigger>
                  ))}
                </Tabs.List>
                <Tabs.Content value="feed" className="min-h-[calc(100dvh-8.5rem)] lg:min-h-[70vh]">
                  <Highlights />
                  <Feed feed={match.feed} />
                </Tabs.Content>
                <Tabs.Content value="card" className="min-h-[calc(100dvh-8.5rem)] lg:min-h-[70vh]">
                  <ScorecardView />
                </Tabs.Content>
                <Tabs.Content value="chat">
                  <ChatView online={!offline} />
                </Tabs.Content>
                <Tabs.Content value="board" className="min-h-[calc(100dvh-8.5rem)] lg:min-h-[70vh]">
                  <LeaderboardView />
                </Tabs.Content>
                <Tabs.Content value="ask" className="min-h-[calc(100dvh-8.5rem)] lg:min-h-[70vh]">
                  <AskView online={!offline} />
                </Tabs.Content>
              </Tabs.Root>
            </div>
            <Announcer feed={match.feed} />
          </>
        )}
      </main>
    </>
  );
}
