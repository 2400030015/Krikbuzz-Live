import type { BallDTO } from '@krikbuzz/shared';
import { chipOf, happened, type ChipTone } from '../lib/format';

const TONES: Record<ChipTone, string> = {
  dot: 'bg-surface-2 text-muted',
  run: 'bg-surface-2 text-text',
  extra: 'border border-line text-text',
  four: 'bg-[#5bd09a] text-ink',
  six: 'bg-gold text-ink',
  wicket: 'bg-[#bd1c30] text-white',
};

export function BallChip({ ball, className = '' }: { ball: BallDTO; className?: string }) {
  const { text, tone } = chipOf(ball);
  return (
    <span
      className={`score inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-full px-1.5 pt-0.5 text-xl font-semibold ${TONES[tone]} ${className}`}
    >
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{happened(ball)}</span>
    </span>
  );
}
