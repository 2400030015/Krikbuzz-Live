/** Says honestly whether the AI took part or the ready-made rules did. */
export function SourceLabel({ source, title }: { source: 'ai' | 'fallback'; title: string }) {
  const ai = source === 'ai';
  return (
    <span
      title={title}
      className={`inline-block rounded border px-1 align-[1px] text-xs font-semibold ${ai ? 'border-sky text-sky' : 'border-line text-muted'}`}
    >
      {ai ? 'AI' : 'Auto'}
    </span>
  );
}
