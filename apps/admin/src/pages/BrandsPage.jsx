import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Plus, RefreshCw, ShieldAlert, Tag, Trash2 } from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { isAdminRole } from '../features/auth/roles.js';
import { Badge, Button, Card, ConfirmDialog, Pagination } from '../components/ui/index.js';
import {
  createBrand,
  deleteBrand,
  listBrands,
  updateBrand,
} from '../features/catalog/catalogService.js';
import { BrandFormDialog } from '../features/catalog/BrandFormDialog.jsx';
import { formatCatalogError } from '../features/catalog/catalogUtils.js';

export function BrandsPage() {
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);

  const searchId = useId();
  const statusId = useId();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);

  const [brands, setBrands] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const [formState, setFormState] = useState({ open: false, mode: 'create', brand: null });
  const [confirmState, setConfirmState] = useState({
    open: false,
    action: null,
    brand: null,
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

  const loadBrands = useCallback(async () => {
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

      const res = await listBrands(
        {
          isAdmin,
          page,
          limit: 20,
          isActive: isActiveParam,
          q: debouncedQuery || undefined,
        },
        { signal: controller.signal }
      );
      if (seq !== seqRef.current) return;

      setBrands(Array.isArray(res.data) ? res.data : []);
      setPagination(res.pagination || null);
      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        setForbidden(true);
        setError('Admin access is required to manage brands.');
      } else {
        setError(formatCatalogError(err, 'Could not load brands.'));
      }
      setBrands([]);
      setPagination(null);
      setLoading(false);
    }
  }, [isAdmin, page, statusFilter, debouncedQuery]);

  useEffect(() => {
    loadBrands();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [loadBrands]);

  const handleSave = async (payload) => {
    if (formState.mode === 'edit' && formState.brand) {
      await updateBrand(formState.brand.id, payload);
      setFeedback({ type: 'success', text: `Brand "${payload.name}" updated.` });
    } else {
      await createBrand(payload);
      setFeedback({ type: 'success', text: `Brand "${payload.name}" created.` });
    }
    setFormState({ open: false, mode: 'create', brand: null });
    await loadBrands();
  };

  const handleConfirmAction = async () => {
    if (actionLockRef.current || !confirmState.brand) return;
    actionLockRef.current = true;
    setConfirmState((prev) => ({ ...prev, loading: true, error: '' }));

    const target = confirmState.brand;
    try {
      if (confirmState.action === 'delete') {
        await deleteBrand(target.id);
        setFeedback({ type: 'success', text: `Brand "${target.name}" deleted.` });
      } else if (confirmState.action === 'toggle') {
        await updateBrand(target.id, { isActive: !target.isActive });
        setFeedback({
          type: 'success',
          text: `Brand "${target.name}" ${target.isActive ? 'deactivated' : 'activated'}.`,
        });
      }
      setConfirmState({ open: false, action: null, brand: null, loading: false, error: '' });
      await loadBrands();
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
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">Brands</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
            Manage cosmetics brands displayed across the storefront and product forms.
          </p>
        </div>
        {isAdmin ? (
          <Button
            type="button"
            onClick={() => setFormState({ open: true, mode: 'create', brand: null })}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Brand</span>
          </Button>
        ) : null}
      </div>

      {!isAdmin ? (
        <div className="rounded-md border border-border bg-subtle/70 px-4 py-3 text-xs text-ink-muted">
          Read-only view: Staff accounts can browse active brands only. Inactive items and brand
          changes require Admin access.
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
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[200px] flex-1">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              Search
            </label>
            <input
              id={searchId}
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by brand name or slug..."
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </div>

          {isAdmin ? (
            <div>
              <label htmlFor={statusId} className="block text-xs font-medium text-ink-muted">
                Status
              </label>
              <select
                id={statusId}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="mt-1 block rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                <option value="all">All statuses</option>
                <option value="active">Active only</option>
                <option value="inactive">Inactive only</option>
              </select>
            </div>
          ) : null}

          <Button type="button" variant="secondary" onClick={loadBrands} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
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
              <div key={i} className="h-11 animate-pulse rounded bg-subtle" />
            ))}
            <p className="text-xs text-ink-muted">Loading brands...</p>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <p className="font-medium">Brands could not be loaded.</p>
            <p className="mt-1 text-xs">{error}</p>
            <button
              type="button"
              onClick={loadBrands}
              className="mt-3 text-xs font-medium underline underline-offset-2"
            >
              Try again
            </button>
          </div>
        ) : brands.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Tag className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-ink">No brands found</p>
            <p className="mt-1 text-xs text-ink-muted">
              {debouncedQuery || statusFilter !== 'all'
                ? 'Try adjusting your search or filter.'
                : 'Add your first brand to classify products.'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-border text-left text-sm">
                <thead>
                  <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                    <th className="py-2.5 pr-4">Brand</th>
                    <th className="px-4 py-2.5">Slug</th>
                    <th className="px-4 py-2.5">Status</th>
                    {isAdmin ? <th className="py-2.5 pl-4 text-right">Actions</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {brands.map((brand) => (
                    <tr key={brand.id}>
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-3">
                          {brand.logo?.url ? (
                            <img
                              src={brand.logo.url}
                              alt=""
                              className="h-8 w-8 shrink-0 rounded border border-border bg-surface object-contain"
                            />
                          ) : null}
                          <div className="min-w-0">
                            <p className="font-medium text-ink">{brand.name}</p>
                            {brand.description ? (
                              <p className="max-w-md truncate text-xs text-ink-muted">
                                {brand.description}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-ink-muted">
                        {brand.slug}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <Badge tone={brand.isActive ? 'success' : 'neutral'}>
                          {brand.isActive ? 'Active' : 'Inactive'}
                        </Badge>
                      </td>
                      {isAdmin ? (
                        <td className="whitespace-nowrap py-3 pl-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setFormState({ open: true, mode: 'edit', brand })}
                              className="text-xs font-medium text-accent hover:underline"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmState({
                                  open: true,
                                  action: 'toggle',
                                  brand,
                                  loading: false,
                                  error: '',
                                })
                              }
                              className="text-xs font-medium text-ink-muted hover:text-ink"
                            >
                              {brand.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmState({
                                  open: true,
                                  action: 'delete',
                                  brand,
                                  loading: false,
                                  error: '',
                                })
                              }
                              aria-label={`Delete ${brand.name}`}
                              className="inline-flex items-center rounded p-1 text-danger hover:bg-danger-soft"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {isAdmin && pagination ? (
              <Pagination
                pagination={pagination}
                onPageChange={setPage}
                disabled={loading}
              />
            ) : null}
          </div>
        )}
      </Card>

      {isAdmin ? (
        <>
          <BrandFormDialog
            open={formState.open}
            mode={formState.mode}
            brand={formState.brand}
            onSubmit={handleSave}
            onClose={() => setFormState({ open: false, mode: 'create', brand: null })}
          />

          <ConfirmDialog
            open={confirmState.open}
            title={
              confirmState.action === 'delete'
                ? 'Delete Brand'
                : confirmState.brand?.isActive
                  ? 'Deactivate Brand'
                  : 'Activate Brand'
            }
            message={
              confirmState.action === 'delete'
                ? `Delete "${confirmState.brand?.name}" permanently? Deletion is blocked if any products (active or inactive) reference it.`
                : confirmState.brand?.isActive
                  ? `Deactivate "${confirmState.brand?.name}"? Deactivation is blocked if active products reference it.`
                  : `Activate "${confirmState.brand?.name}"?`
            }
            confirmLabel={
              confirmState.action === 'delete'
                ? 'Delete'
                : confirmState.brand?.isActive
                  ? 'Deactivate'
                  : 'Activate'
            }
            confirmVariant={confirmState.action === 'delete' ? 'danger' : 'primary'}
            loading={confirmState.loading}
            error={confirmState.error}
            onConfirm={handleConfirmAction}
            onClose={() =>
              setConfirmState({ open: false, action: null, brand: null, loading: false, error: '' })
            }
          />
        </>
      ) : null}
    </div>
  );
}
