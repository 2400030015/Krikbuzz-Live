import { useQuery } from '@tanstack/react-query';
import { getMatch } from '../lib/queries';
import { MATCH_ID } from '../live/match-id';
import { Plates } from './Scoreboard';

/** The real score on the painted board, so the login page already shows what is behind it. */
export function LiveTeaser() {
  const { data } = useQuery({
    queryKey: ['teaser'],
    queryFn: () => getMatch(MATCH_ID),
    refetchInterval: 3_000,
  });
  return (
    <div className="board flex min-h-40 flex-col justify-center p-4 sm:p-6 lg:min-h-0 lg:p-8">
      {data !== undefined && (
        <>
          <p className="flex items-center gap-2 font-semibold">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-[#ff5a6b]" />
            <span className="shrink-0">Live now</span>
            <span className="truncate font-normal text-muted">
              <span className="sm:hidden">
                {data.teams.batting.short} v {data.teams.bowling.short}
              </span>
              <span className="max-sm:hidden">
                {data.teams.batting.name} v {data.teams.bowling.name}
              </span>
            </span>
          </p>
          <p className="sr-only">
            {data.score.runs} for {data.score.wickets} after {data.score.overs} overs
          </p>
          <div aria-hidden="true" className="mt-3 flex items-end gap-3">
            <div className="score flex gap-[0.05em] text-[4.25rem] leading-none font-semibold lg:text-[7.5rem]">
              <Plates value={String(data.score.runs)} />
            </div>
            <div className="score flex gap-[0.05em] text-[4.25rem] leading-none font-semibold lg:text-[7.5rem]">
              <Plates value={String(data.score.wickets)} out />
            </div>
            <div className="score ml-auto text-right text-4xl font-semibold lg:text-6xl">
              {data.score.overs}
              <span className="block font-sans text-sm font-normal text-muted">overs</span>
            </div>
          </div>
          <div className="mt-8 border-t border-line pt-5 text-lg max-lg:hidden">
            <p className="mb-4 text-gold-text">
              {data.score.required === null
                ? 'First innings, setting a target'
                : `${String(data.score.required)} needed from ${String(data.score.ballsRemaining)} balls`}
            </p>
            {data.batters
              .filter((b) => !b.out)
              .map((b) => (
                <p key={b.id} className="mt-2 flex items-baseline justify-between gap-4">
                  <span className="truncate">
                    {b.name}
                    {b.onStrike && <span className="text-gold-text"> *</span>}
                  </span>
                  <span>
                    <span className="score text-3xl font-semibold">{b.runs}</span>{' '}
                    <span className="text-muted">({b.balls})</span>
                  </span>
                </p>
              ))}
            {data.bowler !== null && (
              <p className="mt-2 flex items-baseline justify-between gap-4 text-muted">
                <span className="truncate">{data.bowler.name}, bowling</span>
                <span className="score text-3xl font-semibold">
                  {data.bowler.wickets}/{data.bowler.runs}
                </span>
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
