import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BatterView, Scorecard } from '@krikbuzz/shared';
import { messageOf } from '../lib/api';
import { rate } from '../lib/format';
import { getScorecard, keys } from '../lib/queries';
import { MATCH_ID, useLive } from '../live/store';
import { Failed, Loading } from './states';

function howOut({ out, dismissal }: BatterView): string {
  if (!out) return 'not out';
  const by = dismissal?.bowler ?? '';
  switch (dismissal?.kind) {
    case 'bowled':
      return `b ${by}`;
    case 'lbw':
      return `lbw b ${by}`;
    case 'caught':
      return `caught, b ${by}`;
    case 'stumped':
      return `stumped, b ${by}`;
    case 'run_out':
      return 'run out';
    default:
      return 'out';
  }
}

const num = 'score px-1.5 py-2 text-right text-lg';
const head = 'px-1.5 py-1 text-right font-normal';

function Innings({ i }: { i: Scorecard['innings'][number] }) {
  const { extras } = i;
  return (
    <section aria-label={`${i.battingTeam.name} innings`}>
      <h3 className="flex items-baseline justify-between bg-surface-2 px-4 py-2">
        <span className="font-semibold">{i.battingTeam.name}</span>
        <span className="score text-xl font-bold">
          {i.score.runs}/{i.score.wickets}{' '}
          <span className="font-medium text-muted">({i.score.overs})</span>
        </span>
      </h3>
      <div className="px-4 py-2">
        <table className="w-full">
          <caption className="sr-only">{i.battingTeam.name} batting</caption>
          <thead className="text-sm text-muted">
            <tr>
              <th scope="col" className="py-1 text-left font-normal">
                Batter
              </th>
              <th scope="col" className={head}>
                R
              </th>
              <th scope="col" className={head}>
                B
              </th>
              <th scope="col" className={head}>
                4s
              </th>
              <th scope="col" className={head}>
                6s
              </th>
              <th scope="col" className={head}>
                SR
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {i.batting.map((b) => (
              <tr key={b.id}>
                <th scope="row" className="py-2 text-left font-semibold">
                  {b.name}
                  <span
                    className={`block text-sm font-normal ${b.out ? 'text-muted' : 'text-turf-text'}`}
                  >
                    {howOut(b)}
                  </span>
                </th>
                <td className={`${num} font-bold`}>{b.runs}</td>
                <td className={num}>{b.balls}</td>
                <td className={num}>{b.fours}</td>
                <td className={num}>{b.sixes}</td>
                <td className={`${num} text-muted`}>
                  {b.strikeRate === null ? '–' : Math.round(b.strikeRate)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="border-t border-line py-2">
          Extras <span className="score text-lg font-bold">{extras.total}</span>{' '}
          <span className="text-muted">
            (wd {extras.wides}, nb {extras.noBalls}, b {extras.byes}, lb {extras.legByes})
          </span>
        </p>
        {i.bowling.length === 0 ? (
          <p className="py-2 text-muted">Innings yet to start</p>
        ) : (
          <table className="w-full border-t border-line">
            <caption className="sr-only">{i.bowlingTeam.name} bowling</caption>
            <thead className="text-sm text-muted">
              <tr>
                <th scope="col" className="py-1 text-left font-normal">
                  Bowler
                </th>
                {['O', 'M', 'R', 'W', 'Econ'].map((h) => (
                  <th key={h} scope="col" className={head}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {i.bowling.map((b) => (
                <tr key={b.id}>
                  <th scope="row" className="py-2 text-left font-semibold">
                    {b.name}
                  </th>
                  <td className={num}>{b.overs}</td>
                  <td className={num}>{b.maidens}</td>
                  <td className={num}>{b.runs}</td>
                  <td className={`${num} font-bold`}>{b.wickets}</td>
                  <td className={`${num} text-muted`}>{rate(b.economy)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

export function ScorecardView() {
  const seq = useLive((s) => s.match?.board.asOfSeq);
  const client = useQueryClient();
  const q = useQuery({ queryKey: keys.scorecard, queryFn: () => getScorecard(MATCH_ID) });
  useEffect(() => {
    void client.invalidateQueries({ queryKey: keys.scorecard }, { cancelRefetch: false });
  }, [client, seq]);

  if (q.data === undefined) {
    return q.isError ? (
      <Failed
        title="The scorecard did not load"
        message={messageOf(q.error)}
        onRetry={() => void q.refetch()}
      />
    ) : (
      <Loading label="Loading scorecard" rows={8} />
    );
  }
  return (
    <div>
      {[...q.data.innings].reverse().map((i) => (
        <Innings key={i.innings} i={i} />
      ))}
    </div>
  );
}
