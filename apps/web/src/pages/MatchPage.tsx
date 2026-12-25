import * as Tabs from '@radix-ui/react-tabs';
import { Announcer } from '../components/Announcer';
import { AskView } from '../components/AskView';
import { ChatView } from '../components/ChatView';
import { Feed } from '../components/Feed';
import { Header } from '../components/Header';
import { LeaderboardView } from '../components/LeaderboardView';
import { PredictPanel } from '../components/PredictPanel';
import { Scoreboard } from '../components/Scoreboard';
import { ScorecardView } from '../components/ScorecardView';
import { Failed, Skeleton } from '../components/states';
import { clock } from '../lib/format';
import { live, useLive, useLiveConnection } from '../live/store';

function MatchSkeleton() {
  return (
    <div role="status" className="grid gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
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
  ['feed', 'Feed'],
  ['card', 'Scorecard'],
  ['chat', 'Chat'],
  ['board', 'Leaderboard'],
  ['ask', 'Ask'],
] as const;

export function MatchPage() {
  useLiveConnection();
  const { match, error, status, notice, updatedAt } = useLive();

  return (
    <>
      <a
        href="#main"
        className="btn absolute top-2 left-2 z-20 -translate-y-20 bg-text text-bg focus:translate-y-0"
      >
        Skip to the match
      </a>
      <Header />
      <main id="main" tabIndex={-1} className="mx-auto max-w-5xl px-3 py-3 outline-none sm:px-4">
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
            {status === 'offline' && (
              <p className="mb-3 rounded-md border border-warn px-4 py-2 text-warn">
                Offline{updatedAt !== null && `, last update ${clock(updatedAt)}`}. The score will
                catch up when you reconnect.
              </p>
            )}
            <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
              <div className="space-y-3 lg:sticky lg:top-17">
                <Scoreboard
                  board={match.board}
                  feed={match.feed}
                  stale={status === 'offline' || status === 'reconnecting'}
                />
                <PredictPanel eligible={match.eligible} online={status !== 'offline'} />
              </div>
              <Tabs.Root defaultValue="feed" className="card overflow-hidden">
                <Tabs.List
                  aria-label="Match details"
                  className="flex border-b border-line px-1 sm:px-3"
                >
                  {TABS.map(([value, label]) => (
                    <Tabs.Trigger
                      key={value}
                      value={value}
                      className="min-h-12 flex-1 border-b-2 border-transparent px-1 font-semibold whitespace-nowrap text-muted -outline-offset-2 data-[state=active]:border-ball-red data-[state=active]:text-text sm:flex-none sm:px-4"
                    >
                      {label}
                    </Tabs.Trigger>
                  ))}
                </Tabs.List>
                <Tabs.Content value="feed" className="min-h-[70vh]">
                  <Feed feed={match.feed} />
                </Tabs.Content>
                <Tabs.Content value="card" className="min-h-[70vh]">
                  <ScorecardView />
                </Tabs.Content>
                <Tabs.Content value="chat">
                  <ChatView online={status !== 'offline'} />
                </Tabs.Content>
                <Tabs.Content value="board" className="min-h-[70vh]">
                  <LeaderboardView />
                </Tabs.Content>
                <Tabs.Content value="ask" className="min-h-[70vh]">
                  <AskView online={status !== 'offline'} />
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
