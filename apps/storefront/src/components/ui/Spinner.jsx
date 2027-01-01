export function Spinner({ label = 'Loading...', className = 'h-5 w-5' }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-ink-muted" role="status">
      <span
        className={`animate-spin rounded-full border-2 border-border border-t-accent ${className}`}
        aria-hidden="true"
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function Skeleton({ className = 'h-4 w-full' }) {
  return (
    <div
      className={`animate-pulse rounded-md bg-subtle ${className}`}
      aria-hidden="true"
    />
  );
}
