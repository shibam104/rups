import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Package, Plus, ShieldAlert, Star } from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { isAdminRole } from '../features/auth/roles.js';
import { Badge, Button, Card, ConfirmDialog } from '../components/ui/index.js';
import { formatCount, formatINR } from '../lib/format.js';
import {
  addVariant,
  archiveProduct,
  archiveVariant,
  getProductDetail,
  listBrands,
  listCategories,
  restoreProduct,
  restoreVariant,
  updateProduct,
  updateVariant,
} from '../features/catalog/catalogService.js';
import { ProductFormDialog } from '../features/catalog/ProductFormDialog.jsx';
import { VariantFormDialog } from '../features/catalog/VariantFormDialog.jsx';
import {
  formatCatalogError,
  formatOptionValuesSummary,
} from '../features/catalog/catalogUtils.js';

export function ProductDetailPage() {
  const { identifier } = useParams();
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);

  const [product, setProduct] = useState(null);
  const [categories, setCategories] = useState([]);
  const [brands, setBrands] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const [editProductOpen, setEditProductOpen] = useState(false);
  const [variantForm, setVariantForm] = useState({ open: false, mode: 'create', variant: null });
  const [confirmState, setConfirmState] = useState({
    open: false,
    kind: null, // product-toggle | product-archive | product-restore | variant-toggle | variant-archive | variant-restore
    target: null,
    loading: false,
    error: '',
  });

  const abortRef = useRef(null);
  const seqRef = useRef(0);
  const actionLockRef = useRef(false);

  const loadProduct = useCallback(async () => {
    if (!identifier) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError('');
    setForbidden(false);

    try {
      const res = await getProductDetail({ isAdmin, identifier }, { signal: controller.signal });
      if (seq !== seqRef.current) return;
      setProduct(res.data || null);
      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        setForbidden(true);
        setError('Admin access is required to manage this product.');
      } else {
        setError(formatCatalogError(err, 'Could not load product details.'));
      }
      setProduct(null);
      setLoading(false);
    }
  }, [isAdmin, identifier]);

  useEffect(() => {
    loadProduct();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [loadProduct]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    const controller = new AbortController();
    Promise.all([
      listCategories({ isAdmin: true, format: 'flat' }, { signal: controller.signal }),
      listBrands({ isAdmin: true, page: 1, limit: 100 }, { signal: controller.signal }),
    ])
      .then(([catRes, brandRes]) => {
        setCategories(Array.isArray(catRes.data) ? catRes.data : []);
        setBrands(Array.isArray(brandRes.data) ? brandRes.data : []);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [isAdmin]);

  const handleSaveProduct = async (payload) => {
    await updateProduct(product.id, payload);
    setEditProductOpen(false);
    setFeedback({ type: 'success', text: `Product "${payload.name}" updated.` });
    await loadProduct();
  };

  const handleSaveVariant = async (payload) => {
    if (variantForm.mode === 'edit' && variantForm.variant) {
      await updateVariant(variantForm.variant.id, payload);
      setFeedback({ type: 'success', text: `Variant "${payload.sku}" updated.` });
    } else {
      await addVariant(product.id, payload);
      setFeedback({ type: 'success', text: `Variant "${payload.sku}" added.` });
    }
    setVariantForm({ open: false, mode: 'create', variant: null });
    await loadProduct();
  };

  const handleSetDefaultVariant = async (variant) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setFeedback(null);
    try {
      await updateProduct(product.id, { defaultVariantId: variant.id });
      setFeedback({
        type: 'success',
        text: `Default variant set to "${variant.label}" (${variant.sku}).`,
      });
      await loadProduct();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatCatalogError(err, 'Could not change default variant.'),
      });
    } finally {
      actionLockRef.current = false;
    }
  };

  const handleConfirmAction = async () => {
    if (actionLockRef.current || !confirmState.kind) return;
    actionLockRef.current = true;
    setConfirmState((prev) => ({ ...prev, loading: true, error: '' }));

    try {
      const { kind, target } = confirmState;
      if (kind === 'product-toggle') {
        await updateProduct(product.id, { isActive: !product.isActive });
        setFeedback({
          type: 'success',
          text: `Product ${product.isActive ? 'deactivated' : 'activated'}.`,
        });
      } else if (kind === 'product-archive') {
        await archiveProduct(product.id);
        setFeedback({ type: 'success', text: 'Product archived.' });
      } else if (kind === 'product-restore') {
        await restoreProduct(product.id);
        setFeedback({ type: 'success', text: 'Product restored from archive.' });
      } else if (kind === 'variant-toggle' && target) {
        await updateVariant(target.id, { isActive: !target.isActive });
        setFeedback({
          type: 'success',
          text: `Variant "${target.sku}" ${target.isActive ? 'deactivated' : 'activated'}.`,
        });
      } else if (kind === 'variant-archive' && target) {
        await archiveVariant(target.id);
        setFeedback({ type: 'success', text: `Variant "${target.sku}" archived.` });
      } else if (kind === 'variant-restore' && target) {
        await restoreVariant(target.id);
        setFeedback({ type: 'success', text: `Variant "${target.sku}" restored.` });
      }
      setConfirmState({ open: false, kind: null, target: null, loading: false, error: '' });
      await loadProduct();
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

  const categoryName = isAdmin
    ? categories.find((c) => c.id === product?.categoryId)?.name || '—'
    : product?.category?.name || '—';
  const brandName = isAdmin
    ? brands.find((b) => b.id === product?.brandId)?.name || '—'
    : product?.brand?.name || '—';

  const variants = product?.variants || [];
  const canAddVariant =
    isAdmin && product && !product.isArchived && (product.hasVariants || variants.length === 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/products"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-muted hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Products</span>
        </Link>
      </div>

      {!isAdmin ? (
        <div className="rounded-md border border-border bg-subtle/70 px-4 py-3 text-xs text-ink-muted">
          Read-only view: Staff accounts can inspect active product and variant details only.
        </div>
      ) : null}

      {feedback ? (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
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

      {loading ? (
        <Card>
          <div role="status" aria-live="polite" className="space-y-3 py-8">
            <div className="h-8 w-1/3 animate-pulse rounded bg-subtle" />
            <div className="h-24 w-full animate-pulse rounded bg-subtle" />
            <p className="text-xs text-ink-muted">Loading product details...</p>
          </div>
        </Card>
      ) : forbidden ? (
        <Card>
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
        </Card>
      ) : error || !product ? (
        <Card>
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <p className="font-medium">Product unavailable.</p>
            <p className="mt-1 text-xs">{error || 'Product not found.'}</p>
          </div>
        </Card>
      ) : (
        <>
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">
                    {product.name}
                  </h1>
                  {product.isArchived ? (
                    <Badge tone="danger">Archived</Badge>
                  ) : (
                    <Badge tone={product.isActive !== false ? 'success' : 'neutral'}>
                      {product.isActive !== false ? 'Active' : 'Inactive'}
                    </Badge>
                  )}
                  <Badge tone="neutral">
                    {product.hasVariants ? 'Multi-variant' : 'Single-variant'}
                  </Badge>
                </div>
                <p className="font-mono text-xs text-ink-muted">{product.slug}</p>
              </div>

              {isAdmin ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setEditProductOpen(true)}
                  >
                    Edit Product
                  </Button>
                  {!product.isArchived ? (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            kind: 'product-toggle',
                            target: product,
                            loading: false,
                            error: '',
                          })
                        }
                      >
                        {product.isActive ? 'Deactivate' : 'Activate'}
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            kind: 'product-archive',
                            target: product,
                            loading: false,
                            error: '',
                          })
                        }
                      >
                        Archive
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      onClick={() =>
                        setConfirmState({
                          open: true,
                          kind: 'product-restore',
                          target: product,
                          loading: false,
                          error: '',
                        })
                      }
                    >
                      Restore
                    </Button>
                  )}
                </div>
              ) : null}
            </div>

            <div className="mt-5 grid gap-6 md:grid-cols-3">
              <div className="md:col-span-2 space-y-4">
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                    Description
                  </h2>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-ink">{product.description}</p>
                </div>

                {product.attributes && Object.keys(product.attributes).length > 0 ? (
                  <div>
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                      Attributes
                    </h2>
                    <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                      {Object.entries(product.attributes).map(([k, v]) => (
                        <div key={k} className="rounded border border-border bg-canvas/50 px-3 py-2 text-xs">
                          <dt className="font-medium uppercase tracking-wide text-ink-muted">{k}</dt>
                          <dd className="mt-0.5 text-ink">
                            {Array.isArray(v) ? v.join(', ') : String(v)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ) : null}
              </div>

              <div className="space-y-4">
                <dl className="space-y-2 rounded-md border border-border bg-canvas/50 p-3.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-ink-muted">Category</dt>
                    <dd className="font-medium text-ink">{categoryName}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-ink-muted">Brand</dt>
                    <dd className="font-medium text-ink">{brandName}</dd>
                  </div>
                  {isAdmin ? (
                    <div className="flex justify-between gap-2">
                      <dt className="text-ink-muted">Tax Class</dt>
                      <dd className="font-mono text-ink">{product.taxClass || 'DEFAULT'}</dd>
                    </div>
                  ) : null}
                  {product.hasVariants ? (
                    <div className="flex justify-between gap-2">
                      <dt className="text-ink-muted">Option Names</dt>
                      <dd className="font-medium text-ink">
                        {(product.optionNames || []).join(', ')}
                      </dd>
                    </div>
                  ) : null}
                </dl>

                {product.images?.length > 0 ? (
                  <div className="grid grid-cols-3 gap-2">
                    {product.images.map((img, i) => (
                      <img
                        key={`${img.publicId}-${i}`}
                        src={img.url}
                        alt={img.alt || product.name}
                        className="aspect-square w-full rounded border border-border object-cover"
                      />
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center justify-center rounded-md border border-dashed border-border py-6 text-xs text-ink-muted">
                    <Package className="mr-2 h-4 w-4" aria-hidden="true" />
                    No product images
                  </div>
                )}
              </div>
            </div>
          </Card>

          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                  Sellable SKUs
                </p>
                <h2 className="mt-1 font-display text-2xl font-semibold text-ink">
                  Product Variants ({variants.length})
                </h2>
                <p className="mt-1 text-xs text-ink-muted">
                  Inventory counts are read-only here. Use Inventory Management (Phase 5D) to adjust
                  stock levels.
                </p>
              </div>

              {isAdmin ? (
                <div className="flex flex-col items-end gap-1">
                  <Button
                    type="button"
                    disabled={!canAddVariant}
                    onClick={() => setVariantForm({ open: true, mode: 'create', variant: null })}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>Add Variant</span>
                  </Button>
                  {!product.hasVariants && variants.length > 0 ? (
                    <span className="text-[11px] text-ink-muted">
                      Single-variant products support one variant only.
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>

            {variants.length === 0 ? (
              <p className="py-10 text-center text-sm text-ink-muted">No variants found.</p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="min-w-full divide-y divide-border text-left text-sm">
                  <thead>
                    <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                      <th className="py-2.5 pr-4">Variant</th>
                      <th className="px-4 py-2.5">SKU</th>
                      <th className="px-4 py-2.5 text-right">Price</th>
                      <th className="px-4 py-2.5 text-right">MRP</th>
                      {isAdmin ? (
                        <th className="px-4 py-2.5 text-right">Stock (Read-Only)</th>
                      ) : (
                        <th className="px-4 py-2.5 text-right">Availability</th>
                      )}
                      <th className="px-4 py-2.5">Status</th>
                      {isAdmin ? <th className="py-2.5 pl-4 text-right">Actions</th> : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {variants.map((v) => {
                      const isDefault = product.defaultVariantId === v.id;
                      const optionSummary = formatOptionValuesSummary(v.optionValues);
                      const canSetDefault =
                        isAdmin && !isDefault && v.isActive && !v.isArchived;

                      return (
                        <tr key={v.id}>
                          <td className="py-3 pr-4">
                            <div className="flex items-center gap-2.5">
                              {v.swatchHex ? (
                                <span
                                  className="inline-block h-5 w-5 shrink-0 rounded-full border border-border"
                                  style={{ backgroundColor: v.swatchHex }}
                                  aria-label={`Swatch ${v.swatchHex}`}
                                />
                              ) : null}
                              <div className="min-w-0">
                                <p className="font-medium text-ink">{v.label}</p>
                                {optionSummary ? (
                                  <p className="text-xs text-ink-muted">{optionSummary}</p>
                                ) : null}
                              </div>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-ink-muted">
                            {v.sku}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-ink">
                            {formatINR(v.pricePaise)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right text-xs text-ink-muted">
                            {v.mrpPaise !== null && v.mrpPaise !== undefined
                              ? formatINR(v.mrpPaise)
                              : '—'}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right text-xs">
                            {isAdmin ? (
                              <div className="space-y-0.5 text-ink-muted">
                                <p>
                                  On hand:{' '}
                                  <span className="font-medium text-ink">
                                    {formatCount(v.stockQuantity)}
                                  </span>{' '}
                                  · Res:{' '}
                                  <span className="font-medium text-ink">
                                    {formatCount(v.reservedQuantity)}
                                  </span>
                                </p>
                                <p>
                                  Avail:{' '}
                                  <span className="font-medium text-ink">
                                    {formatCount(v.availableQuantity)}
                                  </span>{' '}
                                  (min {formatCount(v.lowStockThreshold)})
                                </p>
                              </div>
                            ) : (
                              <Badge tone={v.inStock ? 'success' : 'warning'}>
                                {v.inStock
                                  ? `${formatCount(v.availableQuantity)} available`
                                  : 'Out of stock'}
                              </Badge>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isDefault ? (
                                <Badge tone="accent">
                                  <Star className="mr-1 h-3 w-3" aria-hidden="true" />
                                  Default
                                </Badge>
                              ) : null}
                              {v.isArchived ? (
                                <Badge tone="danger">Archived</Badge>
                              ) : (
                                <Badge tone={v.isActive !== false ? 'success' : 'neutral'}>
                                  {v.isActive !== false ? 'Active' : 'Inactive'}
                                </Badge>
                              )}
                            </div>
                          </td>
                          {isAdmin ? (
                            <td className="whitespace-nowrap py-3 pl-4 text-right">
                              <div className="inline-flex items-center gap-2.5">
                                {canSetDefault ? (
                                  <button
                                    type="button"
                                    onClick={() => handleSetDefaultVariant(v)}
                                    className="text-xs font-medium text-accent hover:underline"
                                  >
                                    Set Default
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVariantForm({ open: true, mode: 'edit', variant: v })
                                  }
                                  className="text-xs font-medium text-ink-muted hover:text-ink"
                                >
                                  Edit
                                </button>
                                {!v.isArchived ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmState({
                                          open: true,
                                          kind: 'variant-toggle',
                                          target: v,
                                          loading: false,
                                          error: '',
                                        })
                                      }
                                      className="text-xs font-medium text-ink-muted hover:text-ink"
                                    >
                                      {v.isActive ? 'Deactivate' : 'Activate'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmState({
                                          open: true,
                                          kind: 'variant-archive',
                                          target: v,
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
                                        kind: 'variant-restore',
                                        target: v,
                                        loading: false,
                                        error: '',
                                      })
                                    }
                                    className="text-xs font-medium text-accent hover:underline"
                                  >
                                    Restore
                                  </button>
                                )}
                              </div>
                            </td>
                          ) : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {isAdmin ? (
            <>
              <ProductFormDialog
                open={editProductOpen}
                mode="edit"
                product={product}
                categories={categories}
                brands={brands}
                onSubmit={handleSaveProduct}
                onClose={() => setEditProductOpen(false)}
              />

              <VariantFormDialog
                open={variantForm.open}
                mode={variantForm.mode}
                product={product}
                variant={variantForm.variant}
                existingVariants={variants}
                onSubmit={handleSaveVariant}
                onClose={() => setVariantForm({ open: false, mode: 'create', variant: null })}
              />

              <ConfirmDialog
                open={confirmState.open}
                title="Confirm Status Change"
                message={
                  confirmState.kind === 'product-archive'
                    ? `Archive "${product.name}"? It will be hidden from the storefront.`
                    : confirmState.kind === 'product-restore'
                      ? `Restore "${product.name}" from archive?`
                      : confirmState.kind === 'product-toggle'
                        ? `${product.isActive ? 'Deactivate' : 'Activate'} "${product.name}"?`
                        : confirmState.kind === 'variant-archive'
                          ? `Archive variant "${confirmState.target?.sku}"?`
                          : confirmState.kind === 'variant-restore'
                            ? `Restore variant "${confirmState.target?.sku}"?`
                            : `${confirmState.target?.isActive ? 'Deactivate' : 'Activate'} variant "${confirmState.target?.sku}"?`
                }
                confirmLabel="Confirm"
                confirmVariant={
                  confirmState.kind === 'product-archive' ||
                  confirmState.kind === 'variant-archive'
                    ? 'danger'
                    : 'primary'
                }
                loading={confirmState.loading}
                error={confirmState.error}
                onConfirm={handleConfirmAction}
                onClose={() =>
                  setConfirmState({ open: false, kind: null, target: null, loading: false, error: '' })
                }
              />
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
