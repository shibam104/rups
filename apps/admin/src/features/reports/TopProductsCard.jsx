import { Package } from 'lucide-react';
import { Card } from '../../components/ui/index.js';
import { formatCount, formatINR } from '../../lib/format.js';

export function TopProductsCard({
  data,
  sortBy,
  onSortByChange,
  loading,
  error,
  onRetry,
}) {
  const items = data?.items || [];

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
            Best Sellers
          </p>
          <h2 className="mt-1 font-display text-2xl font-semibold text-ink">
            Top-Selling Products
          </h2>
          <p className="mt-1 text-xs text-ink-muted">
            Ranked from immutable order item snapshots (pre-tax line totals; excludes cancelled,
            expired, unpaid, and refunded orders).
          </p>
        </div>

        <div
          role="group"
          aria-label="Top products ranking"
          className="inline-flex rounded-md border border-border bg-canvas p-0.5"
        >
          {[
            { value: 'revenue', label: 'By Revenue' },
            { value: 'quantity', label: 'By Quantity' },
          ].map((opt) => {
            const selected = sortBy === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={selected}
                onClick={() => onSortByChange(opt.value)}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  selected
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <div role="status" aria-live="polite" className="mt-5 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-12 w-full animate-pulse rounded-md bg-subtle" />
          ))}
          <p className="text-xs text-ink-muted">Loading top products...</p>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="mt-5 rounded-md border border-danger/25 bg-danger-soft p-4 text-sm text-danger"
        >
          <p className="font-medium">Top products could not be loaded.</p>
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
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <Package className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-ink">No product sales in this range</p>
          <p className="mt-1 text-xs text-ink-muted">
            Completed and paid order snapshots will rank automatically once sales occur.
          </p>
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full divide-y divide-border text-left text-sm">
            <thead>
              <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                <th className="py-2.5 pr-4">Product</th>
                <th className="px-4 py-2.5 text-right">Units Sold</th>
                <th className="px-4 py-2.5 text-right">Orders</th>
                <th className="py-2.5 pl-4 text-right">Pre-tax Item Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((item, idx) => (
                <tr key={item.productId}>
                  <td className="py-3 pr-4">
                    <div className="flex items-center gap-3">
                      <span className="w-5 text-xs font-medium text-ink-muted">{idx + 1}.</span>
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt=""
                          className="h-10 w-10 shrink-0 rounded-md border border-border object-cover"
                        />
                      ) : (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-ink-muted">
                          <Package className="h-4 w-4" aria-hidden="true" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">{item.name}</p>
                        <p className="truncate text-xs text-ink-muted">
                          {item.brandName} &middot; {item.categoryName}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-ink">
                    {formatCount(item.quantitySold)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right text-ink-muted">
                    {formatCount(item.orderCount)}
                  </td>
                  <td className="whitespace-nowrap py-3 pl-4 text-right font-medium text-ink">
                    {formatINR(item.revenuePaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
