export function Badge({ children, tone = 'neutral', className = '' }) {
  const tones = {
    neutral: 'bg-subtle text-ink-muted border-border',
    accent: 'bg-accent-soft text-accent border-accent/20',
    success: 'bg-success-soft text-success border-success/20',
    warning: 'bg-warning-soft text-warning border-warning/20',
    danger: 'bg-danger-soft text-danger border-danger/20',
  };

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide ${tones[tone] || tones.neutral} ${className}`}
    >
      {children}
    </span>
  );
}
