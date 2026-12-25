import type { BallDTO } from '@krikbuzz/shared';
import { happened } from '../lib/format';

/**
 * Spoken updates for screen readers. A ball every few seconds would never stop talking, so
 * only wickets (at once) and the end of each over (when the reader is free) are announced.
 */
export function Announcer({ feed }: { feed: BallDTO[] }) {
  const recent = feed.slice(-12);
  const wicket = recent.findLast((b) => b.wicket !== null);
  const over = recent.findLast((b) => b.legal && b.score.legalBalls % 6 === 0);
  const score = (b: BallDTO) => `${String(b.score.runs)} for ${String(b.score.wickets)}`;
  return (
    <div className="sr-only">
      <p aria-live="assertive">
        {wicket !== undefined && `Wicket. ${happened(wicket)}. ${score(wicket)}.`}
      </p>
      <p aria-live="polite">
        {over !== undefined && `End of over ${String(over.overNumber)}. ${score(over)}.`}
      </p>
    </div>
  );
}
