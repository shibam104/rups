import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { FolderTree, Plus, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { isAdminRole } from '../features/auth/roles.js';
import { Badge, Button, Card, ConfirmDialog } from '../components/ui/index.js';
import {
  createCategory,
  deleteCategory,
  listCategories,
  updateCategory,
} from '../features/catalog/catalogService.js';
import { CategoryFormDialog } from '../features/catalog/CategoryFormDialog.jsx';
import {
  buildCategoryHierarchy,
  formatCatalogError,
} from '../features/catalog/catalogUtils.js';

export function CategoriesPage() {
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);

  const searchId = useId();
  const statusId = useId();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // all | active | inactive

  const [categories, setCategories] = useState([]);
  const [allCategories, setAllCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const [formState, setFormState] = useState({ open: false, mode: 'create', category: null });
  const [confirmState, setConfirmState] = useState({
    open: false,
    action: null, // toggle | delete
    category: null,
    loading: false,
    error: '',
  });

  const abortRef = useRef(null);
  const seqRef = useRef(0);
  const actionLockRef = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchInput.trim()), 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadCategories = useCallback(async () => {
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

      const listRes = await listCategories(
        {
          isAdmin,
          format: 'flat',
          isActive: isActiveParam,
          q: isAdmin && debouncedQuery ? debouncedQuery : undefined,
        },
        { signal: controller.signal }
      );
      if (seq !== seqRef.current) return;

      const rows = Array.isArray(listRes.data) ? listRes.data : [];
      setCategories(rows);

      // Keep unfiltered hierarchy for parent selection & parent name resolution
      if (!isAdmin || (!debouncedQuery && isActiveParam === undefined)) {
        setAllCategories(rows);
      } else {
        const allRes = await listCategories(
          { isAdmin: true, format: 'flat' },
          { signal: controller.signal }
        );
        if (seq !== seqRef.current) return;
        setAllCategories(Array.isArray(allRes.data) ? allRes.data : []);
      }

      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        setForbidden(true);
        setError('Admin access is required to manage categories.');
      } else {
        setError(formatCatalogError(err, 'Could not load categories.'));
      }
      setCategories([]);
      setLoading(false);
    }
  }, [isAdmin, debouncedQuery, statusFilter]);

  useEffect(() => {
    loadCategories();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [loadCategories]);

  const { orderedRows, parentNameMap } = useMemo(() => {
    const filtered =
      !isAdmin && debouncedQuery
        ? categories.filter(
            (c) =>
              c.name.toLowerCase().includes(debouncedQuery.toLowerCase()) ||
              c.slug.toLowerCase().includes(debouncedQuery.toLowerCase())
          )
        : categories;

    const { ordered } = buildCategoryHierarchy(filtered);
    const nameMap = new Map(allCategories.map((c) => [c.id, c.name]));
    return { orderedRows: ordered, parentNameMap: nameMap };
  }, [categories, allCategories, isAdmin, debouncedQuery]);

  const handleSave = async (payload) => {
    if (formState.mode === 'edit' && formState.category) {
      await updateCategory(formState.category.id, payload);
      setFeedback({ type: 'success', text: `Category "${payload.name}" updated.` });
    } else {
      await createCategory(payload);
      setFeedback({ type: 'success', text: `Category "${payload.name}" created.` });
    }
    setFormState({ open: false, mode: 'create', category: null });
    await loadCategories();
  };

  const handleConfirmAction = async () => {
    if (actionLockRef.current || !confirmState.category) return;
    actionLockRef.current = true;
    setConfirmState((prev) => ({ ...prev, loading: true, error: '' }));

    const target = confirmState.category;
    try {
      if (confirmState.action === 'delete') {
        await deleteCategory(target.id);
        setFeedback({ type: 'success', text: `Category "${target.name}" deleted.` });
      } else if (confirmState.action === 'toggle') {
        await updateCategory(target.id, { isActive: !target.isActive });
        setFeedback({
          type: 'success',
          text: `Category "${target.name}" ${target.isActive ? 'deactivated' : 'activated'}.`,
        });
      }
      setConfirmState({ open: false, action: null, category: null, loading: false, error: '' });
      await loadCategories();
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
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">Categories</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
            Organize nested product categories. Active categories require every ancestor in the
            hierarchy to be active.
          </p>
        </div>
        {isAdmin ? (
          <Button
            type="button"
            onClick={() => setFormState({ open: true, mode: 'create', category: null })}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Category</span>
          </Button>
        ) : null}
      </div>

      {!isAdmin ? (
        <div className="rounded-md border border-border bg-subtle/70 px-4 py-3 text-xs text-ink-muted">
          Read-only view: Staff accounts can browse active categories only. Inactive items and
          category changes require Admin access.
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
              placeholder="Search by name or slug..."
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
                onChange={(e) => setStatusFilter(e.target.value)}
                className="mt-1 block rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                <option value="all">All statuses</option>
                <option value="active">Active only</option>
                <option value="inactive">Inactive only</option>
              </select>
            </div>
          ) : null}

          <Button type="button" variant="secondary" onClick={loadCategories} disabled={loading}>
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
            <p className="text-xs text-ink-muted">Loading categories...</p>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <p className="font-medium">Categories could not be loaded.</p>
            <p className="mt-1 text-xs">{error}</p>
            <button
              type="button"
              onClick={loadCategories}
              className="mt-3 text-xs font-medium underline underline-offset-2"
            >
              Try again
            </button>
          </div>
        ) : orderedRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <FolderTree className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-ink">No categories found</p>
            <p className="mt-1 text-xs text-ink-muted">
              {debouncedQuery || statusFilter !== 'all'
                ? 'Try adjusting your search or filter.'
                : 'Create your first category to organize cosmetics products.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-border text-left text-sm">
              <thead>
                <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                  <th className="py-2.5 pr-4">Category</th>
                  <th className="px-4 py-2.5">Slug</th>
                  <th className="px-4 py-2.5">Parent</th>
                  <th className="px-4 py-2.5 text-right">Order</th>
                  <th className="px-4 py-2.5">Status</th>
                  {isAdmin ? <th className="py-2.5 pl-4 text-right">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {orderedRows.map((cat) => (
                  <tr key={cat.id}>
                    <td className="py-3 pr-4">
                      <div
                        className="flex items-center gap-2"
                        style={{ paddingLeft: `${cat.depth * 18}px` }}
                      >
                        {cat.depth > 0 ? (
                          <span className="text-ink-muted" aria-hidden="true">
                            └
                          </span>
                        ) : null}
                        {cat.image?.url ? (
                          <img
                            src={cat.image.url}
                            alt=""
                            className="h-8 w-8 shrink-0 rounded border border-border object-cover"
                          />
                        ) : null}
                        <div className="min-w-0">
                          <p className="font-medium text-ink">{cat.name}</p>
                          {cat.description ? (
                            <p className="max-w-xs truncate text-xs text-ink-muted">
                              {cat.description}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-ink-muted">
                      {cat.slug}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-ink-muted">
                      {cat.parentId ? parentNameMap.get(cat.parentId) || 'Parent' : 'Top-level'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right text-xs text-ink-muted">
                      {cat.sortOrder ?? 0}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <Badge tone={cat.isActive ? 'success' : 'neutral'}>
                        {cat.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </td>
                    {isAdmin ? (
                      <td className="whitespace-nowrap py-3 pl-4 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setFormState({ open: true, mode: 'edit', category: cat })
                            }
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
                                category: cat,
                                loading: false,
                                error: '',
                              })
                            }
                            className="text-xs font-medium text-ink-muted hover:text-ink"
                          >
                            {cat.isActive ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                action: 'delete',
                                category: cat,
                                loading: false,
                                error: '',
                              })
                            }
                            aria-label={`Delete ${cat.name}`}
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
        )}
      </Card>

      {isAdmin ? (
        <>
          <CategoryFormDialog
            open={formState.open}
            mode={formState.mode}
            category={formState.category}
            allCategories={allCategories}
            onSubmit={handleSave}
            onClose={() => setFormState({ open: false, mode: 'create', category: null })}
          />

          <ConfirmDialog
            open={confirmState.open}
            title={
              confirmState.action === 'delete'
                ? 'Delete Category'
                : confirmState.category?.isActive
                  ? 'Deactivate Category'
                  : 'Activate Category'
            }
            message={
              confirmState.action === 'delete'
                ? `Delete "${confirmState.category?.name}" permanently? Deletion is blocked if child categories or any products (active or inactive) reference it.`
                : confirmState.category?.isActive
                  ? `Deactivate "${confirmState.category?.name}"? Deactivation is blocked if active descendants or active products depend on it.`
                  : `Activate "${confirmState.category?.name}"? All ancestor categories must be active.`
            }
            confirmLabel={
              confirmState.action === 'delete'
                ? 'Delete'
                : confirmState.category?.isActive
                  ? 'Deactivate'
                  : 'Activate'
            }
            confirmVariant={confirmState.action === 'delete' ? 'danger' : 'primary'}
            loading={confirmState.loading}
            error={confirmState.error}
            onConfirm={handleConfirmAction}
            onClose={() =>
              setConfirmState({ open: false, action: null, category: null, loading: false, error: '' })
            }
          />
        </>
      ) : null}
    </div>
  );
}
