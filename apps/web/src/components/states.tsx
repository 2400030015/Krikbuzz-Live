import type { ReactNode } from 'react';

export function Skeleton({ className }: { className: string }) {
  return <div className={`skeleton ${className}`} aria-hidden="true" />;
}

export function Loading({ label, rows = 5 }: { label: string; rows?: number }) {
  return (
    <div role="status" className="space-y-3 p-4">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-9" />
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-4 py-10 text-center">
      <p className="font-semibold">{title}</p>
      {children !== undefined && <p className="mt-1 text-muted">{children}</p>}
    </div>
  );
}

export function Failed({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="px-4 py-10 text-center">
      <p className="font-semibold">{title}</p>
      <p className="mt-1 text-muted">{message}</p>
      <button type="button" onClick={onRetry} className="btn mt-4 bg-text text-bg">
        Try again
      </button>
    </div>
  );
}
