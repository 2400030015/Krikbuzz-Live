import { useQuery } from '@tanstack/react-query';
import { getSummary, keys } from '../lib/queries';
import { MATCH_ID } from '../live/match-id';
import { SourceLabel } from './SourceLabel';

/** The last finished innings in three facts, above the feed. Nothing until one has ended. */
export function Highlights() {
  const { data } = useQuery({ queryKey: keys.summary, queryFn: () => getSummary(MATCH_ID) });
  const s = data?.summary;
  if (s === undefined || s === null) return null;
  return (
    <section aria-labelledby="highlights" className="border-b border-line p-4">
      <h3 id="highlights" className="flex flex-wrap items-baseline gap-x-2 font-semibold">
        {s.team.name}{' '}
        <span className="score text-xl">
          {s.runs}/{s.wickets} <span className="font-medium text-muted">({s.overs})</span>
        </span>
        <span className="font-normal text-muted">innings highlights</span>
        <SourceLabel
          source={s.source}
          title={
            s.source === 'ai'
              ? 'Three facts chosen by AI, numbers from the match'
              : 'Three facts chosen by rule, no AI used'
          }
        />
      </h3>
      <ul className="mt-2 space-y-1.5">
        {s.highlights.map((h) => (
          <li key={h.text} className="border-l-4 border-gold pl-3">
            {h.text}
          </li>
        ))}
      </ul>
    </section>
  );
}
