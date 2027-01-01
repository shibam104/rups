import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, RefreshCw, ShieldAlert } from 'lucide-react';
import { Badge, Button, Card, Pagination } from '../../components/ui/index.js';
import { formatCount } from '../../lib/format.js';
import { formatCatalogError } from '../catalog/catalogUtils.js';
import { listLowStockVariants } from './inventoryService.js';
import { getStockStatus } from './inventoryConstants.js';

export function LowStockSection({
  isAdmin,
  refreshKey = 0,
  onAdjustVariant,
  onViewHistory,
}) {
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);

  const abortRef = useRef(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError('');
    setForbidden(false);

    try {
      const res = await listLowStockVariants({ page, limit: 20 }, { signal: controller.signal });
      if (seq !== seqRef.current) return;
      setItems(Array.isArray(res.data) ? res.data : []);
      setPagination(res.pagination || null);
      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        setForbidden(true);
        setError('You do not have permission to view low-stock variants.');
      } else {
        setError(formatCatalogError(err, 'Could not load low-stock variants.'));
      }
      setItems([]);
      setPagination(null);
      setLoading(false);
    }
  }, [page, refreshKey]);

  useEffect(() => {
    load();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [load]);

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            Low-Stock Variants
          </h2>
          <p className="mt-1 text-xs text-ink-muted">
            Active, non-archived variants (under active products) where available quantity
            (on-hand minus reserved) is at or below the low-stock threshold. Search/filtering is not
            currently exposed on this endpoint.
          </p>
        </div>
        <Button type="button" variant="secondary" onClick={load} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      {forbidden ? (
        <div
          role="alert"
          className="mt-4 flex items-start gap-3 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Access restricted</p>
            <p className="mt-1 text-xs">{error}</p>
          </div>
        </div>
      ) : loading ? (
        <div role="status" aria-live="polite" className="mt-4 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-12 animate-pulse rounded bg-subtle" />
          ))}
          <p className="text-xs text-ink-muted">Loading low-stock variants...</p>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="mt-4 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
        >
          <p className="font-medium">Low-stock list could not be loaded.</p>
          <p className="mt-1 text-xs">{error}</p>
          <button
            type="button"
            onClick={load}
            className="mt-3 text-xs font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <AlertTriangle className="h-8 w-8 text-success/70" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-ink">No low-stock variants right now</p>
          <p className="mt-1 text-xs text-ink-muted">
            All active variants are currently above their low-stock thresholds.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-border text-left text-sm">
              <thead>
                <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                  <th className="py-2.5 pr-4">Product / Variant</th>
                  <th className="px-4 py-2.5">SKU</th>
                  <th className="px-4 py-2.5 text-right">On-Hand</th>
                  <th className="px-4 py-2.5 text-right">Reserved</th>
                  <th className="px-4 py-2.5 text-right">Available</th>
                  <th className="px-4 py-2.5 text-right">Threshold</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="py-2.5 pl-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((item) => {
                  const status = getStockStatus(item.availableQuantity, item.lowStockThreshold);
                  const productHref = `/products/${encodeURIComponent(
                    isAdmin ? item.productId : item.productSlug
                  )}`;

                  return (
                    <tr key={item.variantId}>
                      <td className="py-3 pr-4">
                        <Link
                          to={productHref}
                          className="font-medium text-ink hover:text-accent hover:underline"
                        >
                          {item.productName}
                        </Link>
                        <p className="text-xs text-ink-muted">{item.label}</p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-ink-muted">
                        {item.sku}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-ink">
                        {formatCount(item.stockQuantity)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-ink-muted">
                        {formatCount(item.reservedQuantity)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-ink">
                        {formatCount(item.availableQuantity)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-ink-muted">
                        {formatCount(item.lowStockThreshold)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </td>
                      <td className="whitespace-nowrap py-3 pl-4 text-right">
                        <div className="inline-flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => onViewHistory(item.variantId)}
                            className="text-xs font-medium text-ink-muted hover:text-ink"
                          >
                            History
                          </button>
                          {isAdmin ? (
                            <button
                              type="button"
                              onClick={() => onAdjustVariant(item)}
                              className="text-xs font-medium text-accent hover:underline"
                            >
                              Adjust Stock
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <Pagination pagination={pagination} onPageChange={setPage} disabled={loading} />
        </div>
      )}
    </Card>
  );
}
