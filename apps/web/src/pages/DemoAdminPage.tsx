import { useRef, useState } from 'react';
import { Link } from 'react-router';
import type { SimulateBody } from '@krikbuzz/shared';
import { Mark } from '../components/icons';
import { Scoreboard } from '../components/Scoreboard';
import { bowlPractice, startPractice, type Practice } from '../live/practice';
import { Bowl } from './AdminPage';

const fresh = () => startPractice(Math.floor(Math.random() * 1_000_000));

/** The admin controls on a practice match, open to everyone. The real ones need an admin login. */
export function DemoAdminPage() {
  const [match, setMatch] = useState<Practice>(fresh);
  const [round, setRound] = useState(0);
  const now = useRef(match);
  const put = (next: Practice) => {
    now.current = next;
    setMatch(next);
  };
  const bowl = ({ outcome }: SimulateBody) => {
    const next = bowlPractice(now.current, outcome);
    put(next);
    return Promise.resolve({ balls: next.feed.slice(-1) });
  };
  const over = match.state.status !== 'live';
  return (
    <>
      <header className="border-b border-line bg-bg">
        <div className="mx-auto flex min-h-14 max-w-6xl items-center justify-between gap-3 px-4">
          <p className="score flex items-center gap-2 text-3xl font-semibold">
            <Mark />
            <span className="pt-1">Krikbuzz</span>
          </p>
          <Link to="/" className="btn px-2 text-sky">
            Leave the demo
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-3 py-4 sm:px-4">
        <h1 className="score text-4xl font-semibold">Demo admin</h1>
        <p className="mb-3 max-w-prose text-muted">
          This is a practice match that only you can see. The real match is run by an admin who has
          logged in.
        </p>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]">
          <Scoreboard key={round} board={match.board} feed={match.feed} stale={false} />
          {over ? (
            <section className="card p-4">
              <h2 className="text-lg font-semibold">The innings is over</h2>
              <p className="text-muted">
                {match.board.score.runs}/{match.board.score.wickets} in {match.board.score.overs}{' '}
                overs.
              </p>
              <button
                type="button"
                className="btn btn-main mt-4 w-full"
                onClick={() => {
                  put(fresh());
                  setRound(round + 1);
                }}
              >
                Start another practice match
              </button>
            </section>
          ) : (
            <Bowl
              note="It goes on the practice board at once. On the real page it reaches every fan."
              onBowl={async (body) => bowl(body)}
            />
          )}
        </div>
      </main>
    </>
  );
}
