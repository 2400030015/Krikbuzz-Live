import { useState } from 'react';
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

/** Digits are keyed by place and value, so only the plate that changes swings. */
export function Plates({ value, out = false }: { value: string; out?: boolean }) {
  return Array.from(value, (digit, i) => {
    const place = value.length - i;
    return (
      <span key={`${String(place)}-${digit}`} className={`plate ${out ? 'plate-out' : ''}`}>
        {digit}
      </span>
    );
  });
}

const MOMENTS = {
  W: ['Wicket', 'bg-[#bd1c30] text-white'],
  six: ['Six', 'bg-gold text-ink'],
  four: ['Four', 'bg-plate text-ink'],
} as const;

/** Plays once when a big ball arrives, never for one that was already there on opening. */
function Moment({ last }: { last: BallDTO | undefined }) {
  const [openedAt] = useState(last?.seq ?? 0);
  if (last === undefined || last.seq <= openedAt) return null;
  const kind = last.wicket !== null ? 'W' : last.boundary;
  if (kind === null) return null;
  const [word, tone] = MOMENTS[kind];
  return (
    <div key={last.seq} aria-hidden="true" className={`moment ${tone}`}>
      <span className="score text-8xl font-semibold">{word}</span>
    </div>
  );
}

const Label = ({ children }: { children: string }) => (
  <span className="mt-1.5 block text-sm text-muted">{children}</span>
);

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
  // Plates shrink with the screen and with the number of digits, so 200/10 fits a small phone.
  const digits = Math.max(4, `${String(score.runs)}${String(score.wickets)}`.length);
  const size = `min(5.75rem, ${String(80 / digits)}vw)`;
  const first = board.innings === 2 ? board.inningsList.find((i) => i.innings === 1) : undefined;
  return (
    <section aria-labelledby="score-title">
      <div className="board">
        <Moment last={feed.at(-1)} />
        <div className="p-4">
          <h2 id="score-title" className="flex flex-wrap items-center gap-x-2 text-muted">
            <span
              aria-hidden="true"
              className="h-5 w-2 rounded-xs"
              style={{ background: teamColor(teams.batting.short) }}
            />
            <span className="text-lg font-semibold text-text">{teams.batting.name}</span> v{' '}
            {teams.bowling.name}
          </h2>
          <div
            className={`mt-3 flex items-end gap-3 transition-opacity ${stale ? 'opacity-60' : ''}`}
          >
            <div>
              <div
                aria-hidden="true"
                className="score flex gap-[0.05em] leading-none font-semibold"
                style={{ fontSize: size }}
              >
                <Plates value={String(score.runs)} />
              </div>
              <Label>Runs</Label>
            </div>
            <div>
              <div
                aria-hidden="true"
                className="score flex gap-[0.05em] leading-none font-semibold"
                style={{ fontSize: size }}
              >
                <Plates value={String(score.wickets)} out />
              </div>
              <Label>Wickets</Label>
            </div>
            <p className="sr-only">
              {score.runs}/{score.wickets}
            </p>
            <p className="ml-auto text-right">
              <span className="score block text-4xl font-semibold min-[360px]:text-5xl">
                {score.overs}
              </span>
              <span className="mt-0.5 block text-sm text-muted"> overs</span>
            </p>
          </div>
          <div className="mt-3 space-y-0.5 border-t border-line pt-3">
            <Chase board={board} />
            <p className="text-muted">
              Run rate {rate(score.crr)}
              {score.rrr !== null && ` · required ${rate(score.rrr)}`}
            </p>
            {first !== undefined && (
              <p className="text-muted">
                {first.team.short} made {first.score.runs}/{first.score.wickets} (
                {first.score.overs})
              </p>
            )}
          </div>
          <div className="mt-3 border-t border-line pt-3">
            <ThisOver balls={thisOver(feed)} />
          </div>
        </div>
      </div>
      <div className="card mt-3 p-4">
        <Players board={board} />
      </div>
    </section>
  );
}
