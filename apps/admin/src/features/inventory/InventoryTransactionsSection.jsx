import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { History, RefreshCw, ShieldAlert } from 'lucide-react';
import { Badge, Button, Card, Pagination } from '../../components/ui/index.js';
import { formatCount } from '../../lib/format.js';
import { formatCatalogError } from '../catalog/catalogUtils.js';
import { listTransactions } from './inventoryService.js';
import {
  INVENTORY_TRANSACTION_TYPES,
  TRANSACTION_TYPE_META,
  formatSignedDelta,
  formatUtcTimestamp,
  isValidObjectId,
} from './inventoryConstants.js';

export function InventoryTransactionsSection({
  isAdmin,
  initialVariantId = '',
  refreshKey = 0,
}) {
  const typeId = useId();
  const variantIdInput = useId();
  const productIdInput = useId();
  const orderIdInput = useId();

  const [draftType, setDraftType] = useState('');
  const [draftVariantId, setDraftVariantId] = useState(initialVariantId);
  const [draftProductId, setDraftProductId] = useState('');
  const [draftOrderId, setDraftOrderId] = useState('');

  const [appliedFilters, setAppliedFilters] = useState({
    type: '',
    variantId: initialVariantId,
    productId: '',
    orderId: '',
  });
  const [filterError, setFilterError] = useState('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);

  const abortRef = useRef(null);
  const seqRef = useRef(0);

  useEffect(() => {
    setDraftVariantId(initialVariantId || '');
    setAppliedFilters((prev) => ({
      ...prev,
      variantId: initialVariantId || '',
    }));
    setPage(1);
    setFilterError('');
  }, [initialVariantId]);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError('');
    setForbidden(false);

    try {
      const res = await listTransactions(
        {
          type: appliedFilters.type || undefined,
          variantId: appliedFilters.variantId || undefined,
          productId: appliedFilters.productId || undefined,
          orderId: appliedFilters.orderId || undefined,
          page,
          limit: 20,
        },
        { signal: controller.signal }
      );
      if (seq !== seqRef.current) return;
      setItems(Array.isArray(res.data) ? res.data : []);
      setPagination(res.pagination || null);
      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        setForbidden(true);
        setError('You do not have permission to view inventory transactions.');
      } else {
        setError(formatCatalogError(err, 'Could not load inventory transactions.'));
      }
      setItems([]);
      setPagination(null);
      setLoading(false);
    }
  }, [appliedFilters, page, refreshKey]);

  useEffect(() => {
    load();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [load]);

  const handleApply = (e) => {
    e.preventDefault();
    const vId = draftVariantId.trim();
    const pId = draftProductId.trim();
    const oId = draftOrderId.trim();

    if (vId && !isValidObjectId(vId)) {
      setFilterError('Variant ID must be a valid 24-character hex ObjectId.');
      return;
    }
    if (pId && !isValidObjectId(pId)) {
      setFilterError('Product ID must be a valid 24-character hex ObjectId.');
      return;
    }
    if (oId && !isValidObjectId(oId)) {
      setFilterError('Order ID must be a valid 24-character hex ObjectId.');
      return;
    }

    setFilterError('');
    setPage(1);
    setAppliedFilters({
      type: draftType,
      variantId: vId,
      productId: pId,
      orderId: oId,
    });
  };

  const handleClear = () => {
    setDraftType('');
    setDraftVariantId('');
    setDraftProductId('');
    setDraftOrderId('');
    setFilterError('');
    setPage(1);
    setAppliedFilters({ type: '', variantId: '', productId: '', orderId: '' });
  };

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            Inventory Transaction History
          </h2>
          <p className="mt-1 text-xs text-ink-muted">
            Read-only, append-only audit ledger. Entries cannot be edited or deleted. Date-range,
            SKU-text search, and resolved actor/product names are not returned by the current ledger
            API.
          </p>
        </div>
        <Button type="button" variant="secondary" onClick={load} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      <form onSubmit={handleApply} noValidate className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label htmlFor={typeId} className="block text-xs font-medium text-ink-muted">
            Transaction Type
          </label>
          <select
            id={typeId}
            value={draftType}
            onChange={(e) => setDraftType(e.target.value)}
            className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="">All types</option>
            {INVENTORY_TRANSACTION_TYPES.map((t) => (
              <option key={t} value={t}>
                {TRANSACTION_TYPE_META[t]?.label || t} ({t})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={variantIdInput} className="block text-xs font-medium text-ink-muted">
            Variant ID
          </label>
          <input
            id={variantIdInput}
            type="text"
            value={draftVariantId}
            onChange={(e) => setDraftVariantId(e.target.value)}
            placeholder="24-hex ObjectId"
            className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>

        <div>
          <label htmlFor={productIdInput} className="block text-xs font-medium text-ink-muted">
            Product ID
          </label>
          <input
            id={productIdInput}
            type="text"
            value={draftProductId}
            onChange={(e) => setDraftProductId(e.target.value)}
            placeholder="24-hex ObjectId"
            className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>

        <div>
          <label htmlFor={orderIdInput} className="block text-xs font-medium text-ink-muted">
            Order ID
          </label>
          <input
            id={orderIdInput}
            type="text"
            value={draftOrderId}
            onChange={(e) => setDraftOrderId(e.target.value)}
            placeholder="24-hex ObjectId"
            className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>

        <div className="flex items-end gap-2">
          <Button type="submit" variant="secondary">
            Filter
          </Button>
          <Button type="button" variant="ghost" onClick={handleClear}>
            Clear
          </Button>
        </div>
      </form>

      {filterError ? (
        <p role="alert" className="mt-2 text-xs font-medium text-danger">
          {filterError}
        </p>
      ) : null}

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
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-12 animate-pulse rounded bg-subtle" />
          ))}
          <p className="text-xs text-ink-muted">Loading inventory ledger...</p>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="mt-4 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
        >
          <p className="font-medium">Transaction history could not be loaded.</p>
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
          <History className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-ink">No ledger transactions found</p>
          <p className="mt-1 text-xs text-ink-muted">
            Adjust your filters or wait for stock mutations to occur.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-border text-left text-xs">
              <thead>
                <tr className="font-medium uppercase tracking-wider text-ink-muted">
                  <th className="py-2.5 pr-3">Timestamp</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5">Variant / Product</th>
                  <th className="px-3 py-2.5 text-right">Stock Δ / After</th>
                  <th className="px-3 py-2.5 text-right">Reserved Δ / After</th>
                  <th className="px-3 py-2.5">Reason</th>
                  <th className="py-2.5 pl-3">Refs (Order / Actor / Tx)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((tx) => {
                  const meta = TRANSACTION_TYPE_META[tx.type] || {
                    label: tx.type,
                    tone: 'neutral',
                  };
                  return (
                    <tr key={tx.id}>
                      <td className="whitespace-nowrap py-3 pr-3 text-ink-muted">
                        {formatUtcTimestamp(tx.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-[11px] text-ink-muted">
                        <p>
                          V:{' '}
                          <button
                            type="button"
                            onClick={() => {
                              setDraftVariantId(tx.variantId);
                              setAppliedFilters((prev) => ({
                                ...prev,
                                variantId: tx.variantId,
                              }));
                              setPage(1);
                            }}
                            className="text-ink hover:text-accent hover:underline"
                          >
                            {tx.variantId}
                          </button>
                        </p>
                        <p>
                          P:{' '}
                          {isAdmin ? (
                            <Link
                              to={`/products/${encodeURIComponent(tx.productId)}`}
                              className="text-accent hover:underline"
                            >
                              {tx.productId}
                            </Link>
                          ) : (
                            <span>{tx.productId}</span>
                          )}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right">
                        <span
                          className={`font-semibold ${
                            tx.stockDelta > 0
                              ? 'text-success'
                              : tx.stockDelta < 0
                                ? 'text-danger'
                                : 'text-ink-muted'
                          }`}
                        >
                          {formatSignedDelta(tx.stockDelta)}
                        </span>
                        <span className="ml-1.5 text-ink-muted">
                          (→ {formatCount(tx.stockAfter)})
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right">
                        <span className="font-medium text-ink">
                          {formatSignedDelta(tx.reservedDelta)}
                        </span>
                        <span className="ml-1.5 text-ink-muted">
                          (→ {formatCount(tx.reservedAfter)})
                        </span>
                      </td>
                      <td className="max-w-xs break-words px-3 py-3 text-ink">
                        {tx.reason}
                      </td>
                      <td className="whitespace-nowrap py-3 pl-3 font-mono text-[11px] text-ink-muted">
                        <p>Tx: {tx.id}</p>
                        {tx.orderId ? <p>Order: {tx.orderId}</p> : null}
                        <p>Actor: {tx.performedBy || 'System'}</p>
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
