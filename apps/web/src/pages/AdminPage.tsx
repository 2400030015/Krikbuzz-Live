import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { BallDTO, SimulateBody } from '@krikbuzz/shared';
import { BallChip } from '../components/BallChip';
import { Header } from '../components/Header';
import { Scoreboard } from '../components/Scoreboard';
import { Failed, Loading } from '../components/states';
import { messageOf } from '../lib/api';
import { happened } from '../lib/format';
import { getDiagnostics, postSimulate } from '../lib/queries';
import { MATCH_ID, live, useLive, useLiveConnection } from '../live/store';
import { useAuth } from '../stores/auth';

const OUTCOMES: [NonNullable<SimulateBody['outcome']>, string][] = [
  ['0', 'No run'],
  ['1', '1 run'],
  ['2', '2 runs'],
  ['3', '3 runs'],
  ['4', 'Four'],
  ['6', 'Six'],
  ['W', 'Wicket'],
  ['Wd', 'Wide'],
  ['Nb', 'No ball'],
  ['B', 'Bye'],
  ['Lb', 'Leg bye'],
];

const Refused = ({ title, children }: { title: string; children: string }) => (
  <main className="mx-auto max-w-md p-6 pt-16 text-center">
    <h1 className="score text-4xl font-semibold">{title}</h1>
    <p className="mt-2 text-muted">{children}</p>
    <div className="mt-6 flex flex-wrap justify-center gap-2">
      <Link to="/login" className="btn btn-main">
        Log in
      </Link>
      <Link to="/demo/admin" className="btn text-sky">
        Try the demo admin
      </Link>
      <Link to="/" className="btn text-sky">
        Go to the match
      </Link>
    </div>
  </main>
);

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-4 border-t border-line py-2.5">
    <dt className="text-muted">{label}</dt>
    <dd className="text-right font-semibold">{value}</dd>
  </div>
);

export function Bowl({
  note,
  onBowl,
}: {
  note: string;
  onBowl: (body: SimulateBody) => Promise<{ balls: BallDTO[] }>;
}) {
  const bowl = useMutation({ mutationFn: onBowl, networkMode: 'always' });
  const last = bowl.data?.balls.at(-1);
  const button =
    'btn border-2 border-line bg-surface-2 px-2 enabled:hover:border-gold disabled:opacity-60';
  return (
    <section aria-labelledby="bowl" className="card p-4">
      <h2 id="bowl" className="text-lg font-semibold">
        Bowl a ball
      </h2>
      <p className="text-muted">{note}</p>
      <button
        type="button"
        disabled={bowl.isPending}
        onClick={() => {
          bowl.mutate({ count: 1 });
        }}
        className="btn btn-main mt-4 w-full disabled:opacity-60"
      >
        Bowl the next ball
      </button>
      <h3 className="mt-5 font-semibold">Or choose what happens</h3>
      <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
        {OUTCOMES.map(([outcome, label]) => (
          <button
            key={outcome}
            type="button"
            disabled={bowl.isPending}
            onClick={() => {
              bowl.mutate({ count: 1, outcome });
            }}
            className={button}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="status" className="mt-4 min-h-9">
        {last !== undefined && !bowl.isPending && (
          <p className="flex items-center gap-3">
            <BallChip ball={last} />
            <span>
              Ball {last.seq} bowled: {happened(last)}
            </span>
          </p>
        )}
      </div>
      {bowl.isError && (
        <p role="alert" className="text-red-text">
          {messageOf(bowl.error)}
        </p>
      )}
    </section>
  );
}

function Status() {
  const { data, error, refetch } = useQuery({
    queryKey: ['diagnostics'],
    queryFn: getDiagnostics,
    refetchInterval: 10_000,
  });
  if (data === undefined) {
    return (
      <div className="card">
        {error === null ? (
          <Loading label="Loading the status" rows={3} />
        ) : (
          <Failed
            title="The status did not load"
            message={messageOf(error)}
            onRetry={() => void refetch()}
          />
        )}
      </div>
    );
  }
  const { requests } = data.ai.budget;
  return (
    <section aria-labelledby="status" className="card p-4">
      <h2 id="status" className="mb-3 text-lg font-semibold">
        AI, last 30 minutes
      </h2>
      <dl>
        <Row label="Lines chosen by AI" value={String(data.commentaryLast30Min.ai)} />
        <Row label="Lines chosen by rule" value={String(data.commentaryLast30Min.fallback)} />
        <Row label="Balls waiting for a line" value={String(data.waitingJobs)} />
        <Row
          label="AI requests since this server started, today"
          value={`${String(requests.used)} of ${String(requests.limit)}`}
        />
        {data.ai.paused && <Row label="AI" value="Paused after errors" />}
      </dl>
    </section>
  );
}

function Tools() {
  useLiveConnection();
  const { match, error, status, saved } = useLive();
  return (
    <>
      <Header compact={false} />
      <main className="mx-auto max-w-6xl px-3 py-4 sm:px-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h1 className="score text-4xl font-semibold">Match control</h1>
          <Link to="/" className="btn text-sky">
            Go to the match
          </Link>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]">
          <div className="space-y-3">
            {match !== null ? (
              <Scoreboard
                board={match.board}
                feed={match.feed}
                stale={status === 'offline' || saved}
              />
            ) : (
              <div className="card">
                {error === null ? (
                  <Loading label="Loading the live match" />
                ) : (
                  <Failed title="The match did not load" message={error} onRetry={live.retry} />
                )}
              </div>
            )}
          </div>
          <div className="space-y-3">
            <Bowl
              note="It is stored and sent to every fan at once, like any other ball."
              onBowl={(body) => postSimulate(MATCH_ID, body)}
            />
            <Status />
          </div>
        </div>
      </main>
    </>
  );
}

/** What is shown here is only a convenience: the server checks the role on every request. */
export function AdminPage() {
  const user = useAuth((s) => s.user);
  if (user === null) {
    return <Refused title="Admins only">Log in with an admin account to open this page.</Refused>;
  }
  if (user.role !== 'admin') {
    return <Refused title="Admins only">You are logged in as a fan.</Refused>;
  }
  return <Tools />;
}
