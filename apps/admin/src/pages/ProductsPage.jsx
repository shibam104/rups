import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Package, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { isAdminRole } from '../features/auth/roles.js';
import { Badge, Button, Card, ConfirmDialog, Pagination } from '../components/ui/index.js';
import { formatINR } from '../lib/format.js';
import {
  archiveProduct,
  createProduct,
  listBrands,
  listCategories,
  listProducts,
  restoreProduct,
  updateProduct,
} from '../features/catalog/catalogService.js';
import { ProductFormDialog } from '../features/catalog/ProductFormDialog.jsx';
import {
  buildCategoryHierarchy,
  formatCatalogError,
} from '../features/catalog/catalogUtils.js';

function getProductPriceRange(product, isAdmin) {
  if (!isAdmin) {
    return {
      min: product.minPricePaise ?? null,
      max: product.maxPricePaise ?? null,
    };
  }
  const activeVariants = (product.variants || []).filter((v) => !v.isArchived);
  const list = activeVariants.length > 0 ? activeVariants : product.variants || [];
  if (list.length === 0) return { min: null, max: null };
  const prices = list.map((v) => v.pricePaise).filter((p) => typeof p === 'number');
  if (prices.length === 0) return { min: null, max: null };
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

export function ProductsPage() {
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);

  const searchId = useId();
  const catFilterId = useId();
  const brandFilterId = useId();
  const statusFilterId = useId();
  const archiveFilterId = useId();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // all | active | inactive
  const [archiveFilter, setArchiveFilter] = useState('non_archived'); // non_archived | archived | all
  const [page, setPage] = useState(1);

  const [categories, setCategories] = useState([]);
  const [brands, setBrands] = useState([]);
  const [products, setProducts] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const [formState, setFormState] = useState({ open: false, mode: 'create', product: null });
  const [confirmState, setConfirmState] = useState({
    open: false,
    action: null, // toggle | archive | restore
    product: null,
    loading: false,
    error: '',
  });

  const abortRef = useRef(null);
  const seqRef = useRef(0);
  const actionLockRef = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      listCategories({ isAdmin, format: 'flat' }, { signal: controller.signal }),
      listBrands({ isAdmin, page: 1, limit: 100 }, { signal: controller.signal }),
    ])
      .then(([catRes, brandRes]) => {
        setCategories(Array.isArray(catRes.data) ? catRes.data : []);
        setBrands(Array.isArray(brandRes.data) ? brandRes.data : []);
      })
      .catch(() => {
        // Keep product listing usable even if lookup fails
      });
    return () => controller.abort();
  }, [isAdmin]);

  const loadProducts = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError('');
    setForbidden(false);

    try {
      const isActiveParam =
        isAdmin && statusFilter === 'active'
          ? true
          : isAdmin && statusFilter === 'inactive'
            ? false
            : undefined;
      const isArchivedParam =
        isAdmin && archiveFilter === 'archived'
          ? true
          : isAdmin && archiveFilter === 'non_archived'
            ? false
            : undefined;

      const res = await listProducts(
        {
          isAdmin,
          q: debouncedQuery || undefined,
          categoryId: isAdmin && categoryFilter ? categoryFilter : undefined,
          brandId: isAdmin && brandFilter ? brandFilter : undefined,
          categorySlug: !isAdmin && categoryFilter ? categoryFilter : undefined,
          brandSlug: !isAdmin && brandFilter ? brandFilter : undefined,
          isActive: isActiveParam,
          isArchived: isArchivedParam,
          page,
          limit: 20,
        },
        { signal: controller.signal }
      );
      if (seq !== seqRef.current) return;

      setProducts(Array.isArray(res.data) ? res.data : []);
      setPagination(res.pagination || null);
      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        setForbidden(true);
        setError('Admin access is required to manage products.');
      } else {
        setError(formatCatalogError(err, 'Could not load products.'));
      }
      setProducts([]);
      setPagination(null);
      setLoading(false);
    }
  }, [isAdmin, debouncedQuery, categoryFilter, brandFilter, statusFilter, archiveFilter, page]);

  useEffect(() => {
    loadProducts();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [loadProducts]);

  const { orderedCategories, catNameMap, brandNameMap } = useMemo(() => {
    const { ordered } = buildCategoryHierarchy(categories);
    return {
      orderedCategories: ordered,
      catNameMap: new Map(categories.map((c) => [c.id, c.name])),
      brandNameMap: new Map(brands.map((b) => [b.id, b.name])),
    };
  }, [categories, brands]);

  const handleSaveProduct = async (payload) => {
    if (formState.mode === 'edit' && formState.product) {
      await updateProduct(formState.product.id, payload);
      setFeedback({ type: 'success', text: `Product "${payload.name}" updated.` });
    } else {
      await createProduct(payload);
      setFeedback({ type: 'success', text: `Product "${payload.name}" created.` });
    }
    setFormState({ open: false, mode: 'create', product: null });
    await loadProducts();
  };

  const handleConfirmAction = async () => {
    if (actionLockRef.current || !confirmState.product) return;
    actionLockRef.current = true;
    setConfirmState((prev) => ({ ...prev, loading: true, error: '' }));

    const target = confirmState.product;
    try {
      if (confirmState.action === 'archive') {
        await archiveProduct(target.id);
        setFeedback({ type: 'success', text: `Product "${target.name}" archived.` });
      } else if (confirmState.action === 'restore') {
        await restoreProduct(target.id);
        setFeedback({ type: 'success', text: `Product "${target.name}" restored.` });
      } else if (confirmState.action === 'toggle') {
        await updateProduct(target.id, { isActive: !target.isActive });
        setFeedback({
          type: 'success',
          text: `Product "${target.name}" ${target.isActive ? 'deactivated' : 'activated'}.`,
        });
      }
      setConfirmState({ open: false, action: null, product: null, loading: false, error: '' });
      await loadProducts();
    } catch (err) {
      setConfirmState((prev) => ({
        ...prev,
        loading: false,
        error: formatCatalogError(err, 'Action could not be completed.'),
      }));
    } finally {
      actionLockRef.current = false;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">Products</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
            Manage parent products and open any product to administer sellable variants, pricing,
            and default selection. Inventory stock is managed separately in Inventory (Phase 5D).
          </p>
        </div>
        {isAdmin ? (
          <Button
            type="button"
            onClick={() => setFormState({ open: true, mode: 'create', product: null })}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Product</span>
          </Button>
        ) : null}
      </div>

      {!isAdmin ? (
        <div className="rounded-md border border-border bg-subtle/70 px-4 py-3 text-xs text-ink-muted">
          Read-only view: Staff accounts can browse active catalog products and variants only.
          Inactive/archived items and mutations require Admin access.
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

      <Card padding="p-4 sm:p-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              Search
            </label>
            <input
              id={searchId}
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name, slug, description..."
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </div>

          <div>
            <label htmlFor={catFilterId} className="block text-xs font-medium text-ink-muted">
              Category
            </label>
            <select
              id={catFilterId}
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">All categories</option>
              {orderedCategories.map((c) => (
                <option key={c.id} value={isAdmin ? c.id : c.slug}>
                  {'\u2014 '.repeat(c.depth)}
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={brandFilterId} className="block text-xs font-medium text-ink-muted">
              Brand
            </label>
            <select
              id={brandFilterId}
              value={brandFilter}
              onChange={(e) => {
                setBrandFilter(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">All brands</option>
              {brands.map((b) => (
                <option key={b.id} value={isAdmin ? b.id : b.slug}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          {isAdmin ? (
            <>
              <div>
                <label htmlFor={statusFilterId} className="block text-xs font-medium text-ink-muted">
                  Status
                </label>
                <select
                  id={statusFilterId}
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  <option value="all">All</option>
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
              <div>
                <label htmlFor={archiveFilterId} className="block text-xs font-medium text-ink-muted">
                  Archive
                </label>
                <select
                  id={archiveFilterId}
                  value={archiveFilter}
                  onChange={(e) => {
                    setArchiveFilter(e.target.value);
                    setPage(1);
                  }}
                  className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  <option value="non_archived">Non-archived</option>
                  <option value="archived">Archived only</option>
                  <option value="all">Include archived</option>
                </select>
              </div>
            </>
          ) : (
            <div className="flex items-end">
              <Button type="button" variant="secondary" onClick={loadProducts} disabled={loading}>
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            </div>
          )}
        </div>
      </Card>

      <Card>
        {forbidden ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Access restricted</p>
              <p className="mt-1 text-xs">{error}</p>
            </div>
          </div>
        ) : loading ? (
          <div role="status" aria-live="polite" className="space-y-3 py-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-14 animate-pulse rounded bg-subtle" />
            ))}
            <p className="text-xs text-ink-muted">Loading products...</p>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <p className="font-medium">Products could not be loaded.</p>
            <p className="mt-1 text-xs">{error}</p>
            <button
              type="button"
              onClick={loadProducts}
              className="mt-3 text-xs font-medium underline underline-offset-2"
            >
              Try again
            </button>
          </div>
        ) : products.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Package className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-ink">No products found</p>
            <p className="mt-1 text-xs text-ink-muted">
              Try adjusting your filters or create a new product.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-border text-left text-sm">
                <thead>
                  <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                    <th className="py-2.5 pr-4">Product</th>
                    <th className="px-4 py-2.5">Category / Brand</th>
                    <th className="px-4 py-2.5 text-right">Variants</th>
                    <th className="px-4 py-2.5 text-right">Price Range</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="py-2.5 pl-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {products.map((product) => {
                    const detailHref = `/products/${encodeURIComponent(
                      isAdmin ? product.id : product.slug
                    )}`;
                    const catLabel = isAdmin
                      ? catNameMap.get(product.categoryId) || '—'
                      : product.category?.name || '—';
                    const brandLabel = isAdmin
                      ? brandNameMap.get(product.brandId) || '—'
                      : product.brand?.name || '—';
                    const priceRange = getProductPriceRange(product, isAdmin);
                    const priceLabel =
                      priceRange.min === null
                        ? '—'
                        : priceRange.min === priceRange.max
                          ? formatINR(priceRange.min)
                          : `${formatINR(priceRange.min)} – ${formatINR(priceRange.max)}`;
                    const thumb = product.images?.[0]?.url;

                    return (
                      <tr key={product.id}>
                        <td className="py-3 pr-4">
                          <div className="flex items-center gap-3">
                            {thumb ? (
                              <img
                                src={thumb}
                                alt=""
                                className="h-10 w-10 shrink-0 rounded-md border border-border object-cover"
                              />
                            ) : (
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-ink-muted">
                                <Package className="h-4 w-4" aria-hidden="true" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <Link
                                to={detailHref}
                                className="font-medium text-ink hover:text-accent hover:underline"
                              >
                                {product.name}
                              </Link>
                              <p className="font-mono text-xs text-ink-muted">{product.slug}</p>
                            </div>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-ink-muted">
                          <p className="font-medium text-ink">{catLabel}</p>
                          <p>{brandLabel}</p>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right text-xs text-ink">
                          {product.variants?.length ?? 0}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-ink">
                          {priceLabel}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {product.isArchived ? (
                              <Badge tone="danger">Archived</Badge>
                            ) : (
                              <Badge tone={product.isActive !== false ? 'success' : 'neutral'}>
                                {product.isActive !== false ? 'Active' : 'Inactive'}
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap py-3 pl-4 text-right">
                          <div className="inline-flex items-center gap-2.5">
                            <Link
                              to={detailHref}
                              className="text-xs font-medium text-accent hover:underline"
                            >
                              {isAdmin ? 'Manage' : 'View'}
                            </Link>
                            {isAdmin ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setFormState({ open: true, mode: 'edit', product })
                                  }
                                  className="text-xs font-medium text-ink-muted hover:text-ink"
                                >
                                  Edit
                                </button>
                                {!product.isArchived ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmState({
                                          open: true,
                                          action: 'toggle',
                                          product,
                                          loading: false,
                                          error: '',
                                        })
                                      }
                                      className="text-xs font-medium text-ink-muted hover:text-ink"
                                    >
                                      {product.isActive ? 'Deactivate' : 'Activate'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmState({
                                          open: true,
                                          action: 'archive',
                                          product,
                                          loading: false,
                                          error: '',
                                        })
                                      }
                                      className="text-xs font-medium text-danger hover:underline"
                                    >
                                      Archive
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmState({
                                        open: true,
                                        action: 'restore',
                                        product,
                                        loading: false,
                                        error: '',
                                      })
                                    }
                                    className="text-xs font-medium text-accent hover:underline"
                                  >
                                    Restore
                                  </button>
                                )}
                              </>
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

      {isAdmin ? (
        <>
          <ProductFormDialog
            open={formState.open}
            mode={formState.mode}
            product={formState.product}
            categories={categories}
            brands={brands}
            onSubmit={handleSaveProduct}
            onClose={() => setFormState({ open: false, mode: 'create', product: null })}
          />

          <ConfirmDialog
            open={confirmState.open}
            title={
              confirmState.action === 'archive'
                ? 'Archive Product'
                : confirmState.action === 'restore'
                  ? 'Restore Product'
                  : confirmState.product?.isActive
                    ? 'Deactivate Product'
                    : 'Activate Product'
            }
            message={
              confirmState.action === 'archive'
                ? `Archive "${confirmState.product?.name}"? Archived products are hidden from the storefront while preserving historical orders.`
                : confirmState.action === 'restore'
                  ? `Restore "${confirmState.product?.name}" from archive? It will remain inactive until explicitly activated.`
                  : confirmState.product?.isActive
                    ? `Deactivate "${confirmState.product?.name}"? It will be hidden from customers.`
                    : `Activate "${confirmState.product?.name}"? Requires active category, brand, and at least one active variant.`
            }
            confirmLabel={
              confirmState.action === 'archive'
                ? 'Archive'
                : confirmState.action === 'restore'
                  ? 'Restore'
                  : confirmState.product?.isActive
                    ? 'Deactivate'
                    : 'Activate'
            }
            confirmVariant={confirmState.action === 'archive' ? 'danger' : 'primary'}
            loading={confirmState.loading}
            error={confirmState.error}
            onConfirm={handleConfirmAction}
            onClose={() =>
              setConfirmState({ open: false, action: null, product: null, loading: false, error: '' })
            }
          />
        </>
      ) : null}
    </div>
  );
}
