import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { messageOf } from '../lib/api';
import { getLeaderboard, keys } from '../lib/queries';
import { MATCH_ID, useLive } from '../live/store';
import { useAuth } from '../stores/auth';
import { Empty, Failed, Loading } from './states';

export function LeaderboardView() {
  const user = useAuth((s) => s.user);
  const cycle = useLive((s) => s.match?.board.cycle);
  const client = useQueryClient();
  const q = useQuery({
    queryKey: [...keys.leaderboard, user?.id ?? null],
    queryFn: () => getLeaderboard(MATCH_ID),
    refetchInterval: 30_000, // in case a live update was missed (§9.9)
  });
  useEffect(() => {
    void client.invalidateQueries({ queryKey: keys.leaderboard }, { cancelRefetch: false });
  }, [client, cycle]);

  if (q.data === undefined) {
    return q.isError ? (
      <Failed
        title="The leaderboard did not load"
        message={messageOf(q.error)}
        onRetry={() => void q.refetch()}
      />
    ) : (
      <Loading label="Loading leaderboard" />
    );
  }
  const { leaderboard, me } = q.data;
  if (leaderboard.length === 0) {
    return (
      <Empty title="No points in this match yet">
        Pick the runs for the next over. Scores appear here when it ends.
      </Empty>
    );
  }
  return (
    <div className="px-4 py-2">
      {me !== undefined && (
        <p className="py-2 font-semibold" role="status">
          You are number {me.rank} with {me.points} points
        </p>
      )}
      <table className="w-full">
        <caption className="sr-only">Prediction leaderboard for this match</caption>
        <thead className="text-sm text-muted">
          <tr>
            <th scope="col" className="w-10 py-1 text-left font-normal">
              Rank
            </th>
            <th scope="col" className="px-2 py-1 text-left font-normal">
              Fan
            </th>
            <th scope="col" className="py-1 text-right font-normal">
              Exact
            </th>
            <th scope="col" className="py-1 pl-4 text-right font-normal">
              Points
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {leaderboard.map((r) => (
            <tr key={r.userId} className={r.userId === user?.id ? 'bg-surface-2' : ''}>
              <td className="score py-2.5 pl-1 text-lg text-muted">{r.rank}</td>
              <th scope="row" className="w-full max-w-0 truncate px-2 text-left font-semibold">
                {r.name}
                {r.userId === user?.id && <span className="text-muted"> (you)</span>}
              </th>
              <td className="score text-right text-lg whitespace-nowrap text-muted">
                {r.exact} of {r.settled}
              </td>
              <td className="score pr-1 pl-4 text-right text-xl font-bold text-gold-text">
                {r.points}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
