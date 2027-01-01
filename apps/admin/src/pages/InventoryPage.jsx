import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Boxes, History, Info, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { isAdminRole } from '../features/auth/roles.js';
import { Badge, Button, Card, Pagination } from '../components/ui/index.js';
import { formatCount } from '../lib/format.js';
import { listProducts } from '../features/catalog/catalogService.js';
import {
  formatCatalogError,
  formatOptionValuesSummary,
} from '../features/catalog/catalogUtils.js';
import {
  adjustStock,
  listLowStockVariants,
  listTransactions,
} from '../features/inventory/inventoryService.js';
import { getStockStatus } from '../features/inventory/inventoryConstants.js';
import { StockAdjustDialog } from '../features/inventory/StockAdjustDialog.jsx';
import { LowStockSection } from '../features/inventory/LowStockSection.jsx';
import { InventoryTransactionsSection } from '../features/inventory/InventoryTransactionsSection.jsx';

const TABS = Object.freeze([
  { id: 'overview', label: 'Overview & Stock', icon: Boxes },
  { id: 'low-stock', label: 'Low Stock', icon: AlertTriangle },
  { id: 'history', label: 'Transaction History', icon: History },
]);

export function InventoryPage() {
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);
  const searchId = useId();

  const [activeTab, setActiveTab] = useState('overview');
  const [historyVariantFilter, setHistoryVariantFilter] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [feedback, setFeedback] = useState(null);

  // Accurate backend summary counts (only those exposed by existing APIs)
  const [countsState, setCountsState] = useState({
    loading: true,
    lowStockTotal: null,
    transactionsTotal: null,
    error: '',
  });

  // Variant stock overview list (derived per page from existing products endpoint)
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [products, setProducts] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [listForbidden, setListForbidden] = useState(false);

  const [adjustTarget, setAdjustTarget] = useState(null);

  const countsAbortRef = useRef(null);
  const countsSeqRef = useRef(0);
  const listAbortRef = useRef(null);
  const listSeqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadCounts = useCallback(async () => {
    countsAbortRef.current?.abort();
    const controller = new AbortController();
    countsAbortRef.current = controller;
    const seq = ++countsSeqRef.current;

    setCountsState({ loading: true, lowStockTotal: null, transactionsTotal: null, error: '' });
    try {
      const [lowRes, txRes] = await Promise.all([
        listLowStockVariants({ page: 1, limit: 1 }, { signal: controller.signal }),
        listTransactions({ page: 1, limit: 1 }, { signal: controller.signal }),
      ]);
      if (seq !== countsSeqRef.current) return;
      setCountsState({
        loading: false,
        lowStockTotal: lowRes.pagination?.total ?? 0,
        transactionsTotal: txRes.pagination?.total ?? 0,
        error: '',
      });
    } catch (err) {
      if (err?.isAborted || seq !== countsSeqRef.current) return;
      setCountsState({
        loading: false,
        lowStockTotal: null,
        transactionsTotal: null,
        error: formatCatalogError(err, 'Could not load inventory summary counts.'),
      });
    }
  }, [refreshKey]);

  const loadVariants = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    setListLoading(true);
    setListError('');
    setListForbidden(false);

    try {
      const res = await listProducts(
        {
          isAdmin,
          q: debouncedQuery || undefined,
          isArchived: isAdmin ? false : undefined,
          page,
          limit: 20,
        },
        { signal: controller.signal }
      );
      if (seq !== listSeqRef.current) return;
      setProducts(Array.isArray(res.data) ? res.data : []);
      setPagination(res.pagination || null);
      setListLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== listSeqRef.current) return;
      if (err?.status === 403) {
        setListForbidden(true);
        setListError('Admin access is required to view full product stock positions.');
      } else {
        setListError(formatCatalogError(err, 'Could not load product variants.'));
      }
      setProducts([]);
      setPagination(null);
      setListLoading(false);
    }
  }, [isAdmin, debouncedQuery, page, refreshKey]);

  useEffect(() => {
    loadCounts();
    return () => {
      countsAbortRef.current?.abort();
      countsSeqRef.current += 1;
    };
  }, [loadCounts]);

  useEffect(() => {
    loadVariants();
    return () => {
      listAbortRef.current?.abort();
      listSeqRef.current += 1;
    };
  }, [loadVariants]);

  const variantRows = useMemo(() => {
    const rows = [];
    for (const product of products) {
      for (const v of product.variants || []) {
        if (isAdmin && v.isArchived) continue;
        rows.push({
          variantId: v.id,
          productId: product.id,
          productName: product.name,
          productSlug: product.slug,
          productActive: product.isActive !== false,
          sku: v.sku,
          label: v.label,
          optionValues: v.optionValues || {},
          stockQuantity: v.stockQuantity,
          reservedQuantity: v.reservedQuantity,
          availableQuantity: v.availableQuantity,
          lowStockThreshold: v.lowStockThreshold,
          inStock: v.inStock,
          isActive: v.isActive !== false,
        });
      }
    }
    return rows;
  }, [products, isAdmin]);

  const handleViewHistory = (variantId) => {
    setHistoryVariantFilter(variantId);
    setActiveTab('history');
  };

  const handleSubmitAdjustment = async (payload) => {
    const res = await adjustStock(payload);
    const updated = res.data?.variant;
    const tx = res.data?.transaction;
    setAdjustTarget(null);
    setFeedback({
      type: 'success',
      text: updated
        ? `Updated ${updated.sku}: on-hand ${formatCount(updated.stockQuantity)}, available ${formatCount(updated.availableQuantity)} (tx ${tx?.id || 'recorded'}).`
        : 'Stock adjustment recorded successfully.',
    });
    setRefreshKey((k) => k + 1);
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-border pb-5">
        <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">Inventory</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
          Monitor variant-level stock positions, low-stock alerts, and the append-only inventory
          transaction ledger. Stock belongs strictly to individual sellable variants.
        </p>
      </div>

      {!isAdmin ? (
        <div className="rounded-md border border-border bg-subtle/70 px-4 py-3 text-xs text-ink-muted">
          Read-only view: Staff accounts can monitor low-stock alerts, inspect transaction history,
          and view active variant availability. Manual stock adjustments require Admin access.
        </div>
      ) : null}

      {feedback ? (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-md border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-success/25 bg-success-soft text-success'
              : 'border-danger/25 bg-danger-soft text-danger'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Summary KPIs — strictly accurate backend counts only */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
            Low-Stock Variants
          </p>
          {countsState.loading ? (
            <div className="mt-3 h-8 w-20 animate-pulse rounded bg-subtle" />
          ) : (
            <p className="mt-2 font-display text-3xl font-semibold text-warning">
              {countsState.lowStockTotal !== null
                ? formatCount(countsState.lowStockTotal)
                : '—'}
            </p>
          )}
          <p className="mt-1 text-xs text-ink-muted">
            Active SKUs with available ≤ threshold
          </p>
        </Card>

        <Card>
          <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
            Ledger Entries
          </p>
          {countsState.loading ? (
            <div className="mt-3 h-8 w-20 animate-pulse rounded bg-subtle" />
          ) : (
            <p className="mt-2 font-display text-3xl font-semibold text-ink">
              {countsState.transactionsTotal !== null
                ? formatCount(countsState.transactionsTotal)
                : '—'}
            </p>
          )}
          <p className="mt-1 text-xs text-ink-muted">
            Append-only inventory audit records
          </p>
        </Card>

        <Card className="bg-canvas/60">
          <div className="flex items-start gap-2.5 text-xs text-ink-muted">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <div>
              <p className="font-semibold text-ink">Store-Wide Totals Unavailable</p>
              <p className="mt-1">
                Total active variants, total on-hand/reserved/available stock, and total
                out-of-stock count are omitted because no backend inventory aggregate endpoint
                exists yet.
              </p>
            </div>
          </div>
        </Card>
      </div>

      {countsState.error ? (
        <p role="alert" className="text-xs font-medium text-danger">
          Summary counts unavailable: {countsState.error}
        </p>
      ) : null}

      {/* Section tabs */}
      <div
        role="tablist"
        aria-label="Inventory sections"
        className="flex flex-wrap gap-2 border-b border-border pb-3"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium transition-colors ${
                selected
                  ? 'bg-accent text-white'
                  : 'border border-border bg-surface text-ink-muted hover:bg-subtle hover:text-ink'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeTab === 'overview' ? (
        <Card>
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
            <div className="min-w-[220px] flex-1">
              <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
                Search products
              </label>
              <input
                id={searchId}
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by product name, slug, or description..."
                className="mt-1 block w-full max-w-md rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
            <Button type="button" variant="secondary" onClick={loadVariants} disabled={listLoading}>
              <RefreshCw
                className={`h-4 w-4 ${listLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </Button>
          </div>

          {!isAdmin ? (
            <p className="mt-3 text-xs text-ink-muted">
              Public catalog view shows available quantities only. Use the Low Stock tab for full
              on-hand, reserved, and threshold counts on flagged variants.
            </p>
          ) : null}

          {listForbidden ? (
            <div
              role="alert"
              className="mt-4 flex items-start gap-3 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
            >
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">Access restricted</p>
                <p className="mt-1 text-xs">{listError}</p>
              </div>
            </div>
          ) : listLoading ? (
            <div role="status" aria-live="polite" className="mt-4 space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded bg-subtle" />
              ))}
              <p className="text-xs text-ink-muted">Loading variant stock positions...</p>
            </div>
          ) : listError ? (
            <div
              role="alert"
              className="mt-4 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
            >
              <p className="font-medium">Variant stock list could not be loaded.</p>
              <p className="mt-1 text-xs">{listError}</p>
              <button
                type="button"
                onClick={loadVariants}
                className="mt-3 text-xs font-medium underline underline-offset-2"
              >
                Try again
              </button>
            </div>
          ) : variantRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Boxes className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium text-ink">No variants found</p>
              <p className="mt-1 text-xs text-ink-muted">
                Try adjusting your search or add products in Catalog Management.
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
                      {isAdmin ? (
                        <>
                          <th className="px-4 py-2.5 text-right">On-Hand</th>
                          <th className="px-4 py-2.5 text-right">Reserved</th>
                          <th className="px-4 py-2.5 text-right">Available</th>
                          <th className="px-4 py-2.5 text-right">Threshold</th>
                        </>
                      ) : (
                        <th className="px-4 py-2.5 text-right">Available</th>
                      )}
                      <th className="px-4 py-2.5">Status</th>
                      <th className="py-2.5 pl-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {variantRows.map((row) => {
                      const status = isAdmin
                        ? getStockStatus(row.availableQuantity, row.lowStockThreshold)
                        : row.availableQuantity > 0
                          ? { label: 'In Stock', tone: 'success' }
                          : { label: 'Out of Stock', tone: 'danger' };
                      const optionText = formatOptionValuesSummary(row.optionValues);
                      const productHref = `/products/${encodeURIComponent(
                        isAdmin ? row.productId : row.productSlug
                      )}`;

                      return (
                        <tr key={row.variantId}>
                          <td className="py-3 pr-4">
                            <Link
                              to={productHref}
                              className="font-medium text-ink hover:text-accent hover:underline"
                            >
                              {row.productName}
                            </Link>
                            <p className="text-xs text-ink-muted">
                              {row.label}
                              {optionText ? ` · ${optionText}` : ''}
                            </p>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-ink-muted">
                            {row.sku}
                          </td>
                          {isAdmin ? (
                            <>
                              <td className="whitespace-nowrap px-4 py-3 text-right text-ink">
                                {formatCount(row.stockQuantity)}
                              </td>
                              <td className="whitespace-nowrap px-4 py-3 text-right text-ink-muted">
                                {formatCount(row.reservedQuantity)}
                              </td>
                              <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-ink">
                                {formatCount(row.availableQuantity)}
                              </td>
                              <td className="whitespace-nowrap px-4 py-3 text-right text-ink-muted">
                                {formatCount(row.lowStockThreshold)}
                              </td>
                            </>
                          ) : (
                            <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-ink">
                              {formatCount(row.availableQuantity)}
                            </td>
                          )}
                          <td className="whitespace-nowrap px-4 py-3">
                            <div className="flex flex-wrap gap-1.5">
                              <Badge tone={status.tone}>{status.label}</Badge>
                              {isAdmin && (!row.isActive || !row.productActive) ? (
                                <Badge tone="neutral">Inactive</Badge>
                              ) : null}
                            </div>
                          </td>
                          <td className="whitespace-nowrap py-3 pl-4 text-right">
                            <div className="inline-flex items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() => handleViewHistory(row.variantId)}
                                className="text-xs font-medium text-ink-muted hover:text-ink"
                              >
                                History
                              </button>
                              {isAdmin ? (
                                <button
                                  type="button"
                                  onClick={() => setAdjustTarget(row)}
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

              <Pagination pagination={pagination} onPageChange={setPage} disabled={listLoading} />
            </div>
          )}
        </Card>
      ) : activeTab === 'low-stock' ? (
        <LowStockSection
          isAdmin={isAdmin}
          refreshKey={refreshKey}
          onAdjustVariant={setAdjustTarget}
          onViewHistory={handleViewHistory}
        />
      ) : (
        <InventoryTransactionsSection
          isAdmin={isAdmin}
          initialVariantId={historyVariantFilter}
          refreshKey={refreshKey}
        />
      )}

      {isAdmin ? (
        <StockAdjustDialog
          open={Boolean(adjustTarget)}
          variant={adjustTarget}
          onSubmit={handleSubmitAdjustment}
          onClose={() => setAdjustTarget(null)}
        />
      ) : null}
    </div>
  );
}
