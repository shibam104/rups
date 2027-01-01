import { CreditCard } from 'lucide-react';
import { Card } from '../../components/ui/index.js';
import { formatBpsPercent, formatCount, formatINR } from '../../lib/format.js';

const METHOD_META = Object.freeze({
  RAZORPAY: { label: 'Razorpay (Online)', barClass: 'bg-accent' },
  CASH: { label: 'Cash (In-Store)', barClass: 'bg-success' },
  UPI: { label: 'UPI (In-Store)', barClass: 'bg-ink' },
  CARD: { label: 'Card (In-Store)', barClass: 'bg-warning' },
});

export function PaymentBreakdownCard({ data, loading, error, onRetry }) {
  const items = data?.items || [];
  const totalRevenuePaise = data?.totalRevenuePaise ?? 0;

  return (
    <Card className="flex h-full flex-col">
      <div className="border-b border-border pb-4">
        <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
          Payment Split
        </p>
        <h2 className="mt-1 font-display text-2xl font-semibold text-ink">
          Payment Breakdown
        </h2>
        <p className="mt-1 text-xs text-ink-muted">
          Recognized revenue from captured online payments and collected store tenders.
        </p>
      </div>

      {loading ? (
        <div role="status" aria-live="polite" className="mt-5 space-y-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="space-y-2">
              <div className="h-3.5 w-2/3 animate-pulse rounded bg-subtle" />
              <div className="h-2 w-full animate-pulse rounded bg-subtle" />
            </div>
          ))}
          <p className="text-xs text-ink-muted">Loading payment breakdown...</p>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="mt-5 rounded-md border border-danger/25 bg-danger-soft p-4 text-sm text-danger"
        >
          <p className="font-medium">Payment breakdown could not be loaded.</p>
          <p className="mt-1 text-xs">{error}</p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 text-xs font-medium underline underline-offset-2"
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : totalRevenuePaise === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
          <CreditCard className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-ink">No captured payments yet</p>
          <p className="mt-1 text-xs text-ink-muted">
            RAZORPAY, CASH, UPI, and CARD splits appear once orders are paid.
          </p>
        </div>
      ) : (
        <div className="mt-5 flex flex-1 flex-col justify-between gap-5">
          <ul className="space-y-4">
            {items.map((row) => {
              const meta = METHOD_META[row.method] || {
                label: row.method,
                barClass: 'bg-accent',
              };
              const widthPct = Math.max(0, Math.min(100, row.shareBps / 100));

              return (
                <li key={row.method} className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="font-medium text-ink">{meta.label}</span>
                    <span className="whitespace-nowrap font-medium text-ink">
                      {formatINR(row.revenuePaise)}
                    </span>
                  </div>
                  <div
                    className="h-2 w-full overflow-hidden rounded-full bg-subtle"
                    aria-hidden="true"
                  >
                    <div
                      className={`h-full rounded-full ${meta.barClass}`}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-ink-muted">
                    <span>
                      {formatCount(row.orderCount)} paid{' '}
                      {row.orderCount === 1 ? 'order' : 'orders'}
                    </span>
                    <span>{formatBpsPercent(row.shareBps)}</span>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="flex items-center justify-between border-t border-border pt-3 text-xs">
            <span className="font-medium text-ink-muted">
              Total ({formatCount(data.totalOrderCount)} paid{' '}
              {data.totalOrderCount === 1 ? 'order' : 'orders'})
            </span>
            <span className="font-semibold text-ink">{formatINR(totalRevenuePaise)}</span>
          </div>
        </div>
      )}
    </Card>
  );
}
