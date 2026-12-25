import type { BallDTO, MatchSnapshot } from '@krikbuzz/shared';
import { plural, rate, teamColor } from '../lib/format';
import { thisOver } from '../live/model';
import { BallChip } from './BallChip';

function Chase({ board }: { board: MatchSnapshot }) {
  const { score } = board;
  if (score.target === null || score.required === null) {
    return <p className="text-muted">First innings, batting to set a target</p>;
  }
  if (score.required === 0) return <p className="font-semibold text-turf-text">Target reached</p>;
  return (
    <p>
      <strong className="font-semibold">
        Need {score.required} from {plural(score.ballsRemaining, 'ball')}
      </strong>
      <span className="text-muted"> · target {score.target}</span>
    </p>
  );
}

function ThisOver({ balls }: { balls: BallDTO[] }) {
  const last = balls.at(-1);
  if (last === undefined) return <p className="text-muted">First ball coming up</p>;
  const legal = balls.filter((b) => b.legal).length;
  const runs = balls.reduce((n, b) => n + b.runs.total, 0);
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <h3 className="font-semibold">Over {last.overNumber}</h3>
        <span className="text-muted">{plural(runs, 'run')}</span>
      </div>
      <ol className="mt-2 flex flex-wrap gap-1.5">
        {balls.map((b) => (
          <li key={b.seq} className="arrive">
            <BallChip ball={b} />
          </li>
        ))}
        {Array.from({ length: Math.max(0, 6 - legal) }, (_, i) => (
          <li
            key={`left-${String(i)}`}
            aria-hidden="true"
            className="size-9 rounded-full border border-dashed border-line"
          />
        ))}
      </ol>
    </div>
  );
}

function Players({ board }: { board: MatchSnapshot }) {
  const cell = 'score py-1 pl-3 text-right text-lg';
  const { bowler, partnership } = board;
  return (
    <div>
      <table className="w-full">
        <caption className="sr-only">At the crease</caption>
        <thead className="text-left text-sm text-muted">
          <tr>
            <th scope="col" className="font-normal">
              Batter
            </th>
            {['Runs', 'Balls', '4s', '6s'].map((h) => (
              <th key={h} scope="col" className="pl-3 text-right font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {board.batters.map((b) => (
            <tr key={b.id}>
              <th scope="row" className="py-1 text-left font-semibold">
                {b.name}
                {b.onStrike && (
                  <span className="text-gold-text">
                    <span aria-hidden="true"> *</span>
                    <span className="sr-only"> (on strike)</span>
                  </span>
                )}
              </th>
              <td className={`${cell} font-bold`}>{b.runs}</td>
              <td className={`${cell} text-muted`}>{b.balls}</td>
              <td className={`${cell} text-muted`}>{b.fours}</td>
              <td className={`${cell} text-muted`}>{b.sixes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-y-1 border-t border-line pt-2">
        {bowler !== null && (
          <>
            <dt>
              <span className="text-muted">Bowling </span>
              <span className="font-semibold">{bowler.name}</span>
            </dt>
            <dd className="score text-right text-lg">
              <span className="font-bold">
                {bowler.wickets}/{bowler.runs}
              </span>{' '}
              <span className="text-muted">({bowler.overs} ov)</span>
            </dd>
          </>
        )}
        <dt className="text-muted">Partnership</dt>
        <dd className="score text-right text-lg">
          {partnership.runs} <span className="text-muted">({partnership.balls})</span>
        </dd>
      </dl>
    </div>
  );
}

export function Scoreboard({
  board,
  feed,
  stale,
}: {
  board: MatchSnapshot;
  feed: BallDTO[];
  stale: boolean;
}) {
  const { score, teams } = board;
  const first = board.innings === 2 ? board.inningsList.find((i) => i.innings === 1) : undefined;
  return (
    <section aria-labelledby="score-title" className="card overflow-hidden">
      <div className="border-l-4 p-4" style={{ borderColor: teamColor(teams.batting.short) }}>
        <h2 id="score-title" className="text-muted">
          <span className="font-semibold text-text">{teams.batting.name}</span> v{' '}
          {teams.bowling.name}
        </h2>
        <p
          className={`score mt-1 flex flex-wrap items-baseline gap-x-3 transition-opacity ${stale ? 'opacity-60' : ''}`}
        >
          <span className="text-7xl leading-none font-bold">
            {score.runs}
            <span className="text-muted">/</span>
            {score.wickets}
          </span>
          <span className="text-2xl font-medium">{score.overs} overs</span>
        </p>
        <div className="mt-3 space-y-0.5">
          <Chase board={board} />
          <p className="text-muted">
            Run rate {rate(score.crr)}
            {score.rrr !== null && ` · required ${rate(score.rrr)}`}
          </p>
          {first !== undefined && (
            <p className="text-muted">
              {first.team.short} made {first.score.runs}/{first.score.wickets} ({first.score.overs})
            </p>
          )}
        </div>
      </div>
      <div className="space-y-4 border-t border-line p-4">
        <ThisOver balls={thisOver(feed)} />
        <Players board={board} />
      </div>
    </section>
  );
}
