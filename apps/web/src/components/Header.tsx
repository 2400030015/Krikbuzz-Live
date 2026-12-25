import { Link } from 'react-router';
import { useLive } from '../live/store';
import { useAuth } from '../stores/auth';

function ConnectionBadge() {
  const { status, attempt, missed } = useLive();
  const text = {
    live: 'Live',
    connecting: 'Connecting…',
    'catching-up': missed > 0 ? `Catching up (${String(missed)})` : 'Catching up',
    reconnecting: attempt > 1 ? `Reconnecting (${String(attempt)})` : 'Reconnecting…',
    offline: 'Offline',
  }[status];
  const live = status === 'live';
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 text-sm font-semibold ${live ? 'text-red-text' : 'text-warn'}`}
    >
      <span
        aria-hidden="true"
        className={`size-2 rounded-full ${live ? 'bg-ball-red' : 'border-2 border-warn'}`}
      />
      {text}
    </span>
  );
}

/** Stays on screen, so the score is visible however far down the feed someone has read. */
export function Header() {
  const user = useAuth((s) => s.user);
  const signOut = useAuth((s) => s.signOut);
  const board = useLive((s) => s.match?.board);
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-bg">
      <div className="mx-auto flex min-h-14 max-w-5xl flex-wrap items-center gap-x-3 px-4">
        <Link
          to="/"
          className="score inline-flex min-h-11 items-center text-xl font-bold tracking-wide"
        >
          Krikbuzz
        </Link>
        <ConnectionBadge />
        {board !== undefined && (
          <span className="score hidden text-lg font-semibold sm:inline">
            {board.teams.batting.short} {board.score.runs}/{board.score.wickets}{' '}
            <span className="font-medium text-muted">({board.score.overs})</span>
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {user === null ? (
            <Link to="/login" className="btn px-2 text-sky">
              Log in
            </Link>
          ) : (
            <>
              <span className="max-w-24 truncate text-muted sm:max-w-48">{user.name}</span>
              <button type="button" onClick={signOut} className="btn px-2 text-sky">
                Log out
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
