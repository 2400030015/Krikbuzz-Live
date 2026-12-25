import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { BUCKETS, type Bucket, type EligibleWindow, type MyPrediction } from '@krikbuzz/shared';
import { ApiError, messageOf } from '../lib/api';
import { plural } from '../lib/format';
import { getMyPredictions, keys, postPrediction } from '../lib/queries';
import { MATCH_ID } from '../live/store';
import { useAuth } from '../stores/auth';

export const isFor = (p: MyPrediction, w: EligibleWindow): boolean =>
  p.cycle === w.cycle && p.innings === w.innings && p.over === w.over;

/** Over names are 1-based for people; the API's `over` starts at 0. */
const overName = (o: { over: number }) => `over ${String(o.over + 1)}`;

function errorText(err: unknown, eligible: EligibleWindow): string {
  if (err instanceof ApiError) {
    if (err.code === 'OVER_LOCKED' || err.code === 'OVER_NOT_ELIGIBLE') {
      return `That over has started. You can still pick ${overName(eligible)}.`;
    }
    if (err.code === 'STALE_CYCLE') return 'A new match has started. Pick again for this one.';
    if (err.code === 'ALREADY_PREDICTED') return 'You already have a pick for this over.';
    if (err.status === 401) return 'Your session ended. Log in again to predict.';
  }
  return messageOf(err);
}

function LastResult({ p }: { p: MyPrediction }) {
  if (p.result === null) {
    return (
      <p className="text-muted">
        Over {p.over + 1}: you picked {p.bucket}. Points come when it ends.
      </p>
    );
  }
  if (p.result.outcome === 'void') {
    return <p className="text-muted">Over {p.over + 1} was not bowled, so your pick is void.</p>;
  }
  const { points, runs } = p.result;
  return (
    <p>
      Over {p.over + 1} went for {plural(runs ?? 0, 'run')}. You picked {p.bucket}:{' '}
      <strong className={points > 0 ? 'text-gold-text' : 'text-muted'}>
        {points > 0 ? `+${plural(points, 'point')}` : 'no points'}
      </strong>
    </p>
  );
}

export function PredictPanel({
  eligible,
  online,
}: {
  eligible: EligibleWindow | null;
  online: boolean;
}) {
  const signedIn = useAuth((s) => s.token !== null);
  const client = useQueryClient();
  const mine = useQuery({
    queryKey: keys.myPredictions,
    queryFn: () => getMyPredictions(MATCH_ID),
    enabled: signedIn,
    refetchInterval: 30_000, // in case a live update was missed (§9.9)
  });
  const submit = useMutation({
    mutationFn: ({ bucket, w }: { bucket: Bucket; w: EligibleWindow }) =>
      postPrediction(MATCH_ID, { innings: w.innings, over: w.over, bucket, cycle: w.cycle }),
    onSettled: () => client.invalidateQueries({ queryKey: keys.myPredictions }),
  });

  if (eligible === null) {
    return (
      <section aria-labelledby="predict-title" className="card p-4">
        <h2 id="predict-title" className="text-lg font-semibold">
          Predict the next over
        </h2>
        <p className="mt-1 text-muted">
          This is the last over. Predictions open again when the next match starts.
        </p>
      </section>
    );
  }

  const list = signedIn ? (mine.data?.predictions ?? []) : [];
  const pick = list.find((p) => isFor(p, eligible));
  const sentFor = submit.variables?.w.windowId === eligible.windowId;
  const chosen =
    pick?.bucket ?? (sentFor && !submit.isError ? submit.variables?.bucket : undefined);
  const previous = list.find((p) => !isFor(p, eligible));
  const locked = chosen !== undefined || !signedIn || !online || submit.isPending;

  return (
    <section aria-labelledby="predict-title" className="card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="predict-title" className="text-lg font-semibold">
          How many runs in over {eligible.over + 1}?
        </h2>
        <span className="text-sm text-muted">Closes at its first ball</span>
      </div>
      <div role="group" aria-labelledby="predict-title" className="mt-3 grid grid-cols-3 gap-2">
        {BUCKETS.map((bucket) => (
          <button
            key={bucket}
            type="button"
            aria-pressed={chosen === bucket}
            disabled={locked}
            onClick={() => {
              submit.mutate({ bucket, w: eligible });
            }}
            className={`score min-h-14 rounded-md border-2 text-2xl font-bold transition-colors ${
              chosen === bucket
                ? 'border-gold bg-gold text-[#14181d]'
                : 'border-line bg-surface-2 enabled:hover:border-gold disabled:text-muted'
            }`}
          >
            {bucket}
          </button>
        ))}
      </div>
      <div className="mt-3 space-y-1">
        {!signedIn && (
          <p>
            <Link to="/signup" className="font-semibold text-sky underline">
              Sign up
            </Link>{' '}
            or{' '}
            <Link to="/login" className="font-semibold text-sky underline">
              log in
            </Link>{' '}
            to predict. 10 points for the right range, 3 for the one next to it.
          </p>
        )}
        <div role="status">
          {chosen !== undefined && (
            <p>
              {submit.isPending
                ? 'Sending your pick…'
                : `You picked ${chosen}. It cannot be changed.`}
            </p>
          )}
          {signedIn && !online && <p className="text-warn">Predictions need a connection.</p>}
        </div>
        {submit.isError && chosen === undefined && (
          <p role="alert" className="text-red-text">
            {errorText(submit.error, eligible)}
          </p>
        )}
        {signedIn && mine.isError && (
          <p className="text-red-text">
            Your picks did not load.{' '}
            <button type="button" className="underline" onClick={() => void mine.refetch()}>
              Try again
            </button>
          </p>
        )}
        {previous !== undefined && <LastResult p={previous} />}
      </div>
    </section>
  );
}
