export function Card({ children, className = '', padding = 'p-5 sm:p-6' }) {
  return (
    <div
      className={`rounded-lg border border-border bg-surface shadow-card ${padding} ${className}`}
    >
      {children}
    </div>
  );
}
