import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Image as ImageIcon, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAdminAuth } from '../../context/AdminAuthContext.jsx';
import { isAdminRole } from '../auth/roles.js';
import { Badge, Button, Dialog, Pagination } from '../../components/ui/index.js';
import { formatCatalogError } from '../catalog/catalogUtils.js';
import { formatUtcDateTime } from '../orders/orderConstants.js';
import {
  MEDIA_STATUSES,
  formatBytes,
  getAssetSelectionBlockReason,
} from './mediaConstants.js';
import { listMedia } from './mediaService.js';

const PICKER_PAGE_LIMIT = 12;

/**
 * Reusable Admin-only Media Picker backed by `GET /api/v1/admin/media`.
 * - Locked to `purpose` so entities can only attach matching managed assets.
 * - Blocks selection of DELETING, manual-review, unavailable, or already-attached assets.
 * - Preserves backend attachment validation as final authority.
 */
export function MediaPickerDialog({
  open,
  purpose = 'products',
  multiple = false,
  maxSelect = 1,
  existingPublicIds = [],
  title = 'Select Media Asset',
  onSelect,
  onClose,
}) {
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);

  const statusFilterId = useId();
  const reviewFilterId = useId();

  const [statusFilter, setStatusFilter] = useState('');
  const [reviewFilter, setReviewFilter] = useState('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [brokenUrls, setBrokenUrls] = useState(() => new Set());
  const [selectionMap, setSelectionMap] = useState(() => new Map());
  const [selectionNotice, setSelectionNotice] = useState('');

  const abortRef = useRef(null);
  const seqRef = useRef(0);

  const existingSet = useMemo(() => new Set(existingPublicIds), [existingPublicIds]);

  const effectiveMaxSelect = multiple ? Math.max(0, maxSelect) : 1;

  useEffect(() => {
    if (!open) return;
    setStatusFilter('');
    setReviewFilter('');
    setPage(1);
    setSelectionMap(new Map());
    setSelectionNotice('');
    setBrokenUrls(new Set());
    setError('');
    setForbidden(false);
  }, [open, purpose]);

  const loadAssets = useCallback(async () => {
    if (!open || !isAdmin) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError('');
    setForbidden(false);

    try {
      const res = await listMedia(
        {
          purpose,
          status: statusFilter || undefined,
          needsManualReview: reviewFilter || undefined,
          page,
          limit: PICKER_PAGE_LIMIT,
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
        setError('Media library access is restricted to Admin accounts.');
      } else {
        setError(formatCatalogError(err, 'Could not load media assets.'));
      }
      setItems([]);
      setPagination(null);
      setLoading(false);
    }
  }, [open, isAdmin, purpose, statusFilter, reviewFilter, page]);

  useEffect(() => {
    if (!open || !isAdmin) return undefined;
    loadAssets();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [open, isAdmin, loadAssets]);

  const selectedAssets = useMemo(() => [...selectionMap.values()], [selectionMap]);

  const toggleSelect = (asset) => {
    const blockReason = getAssetSelectionBlockReason(asset, {
      expectedPurpose: purpose,
      existingPublicIds: existingSet,
    });
    if (blockReason) {
      setSelectionNotice(blockReason);
      return;
    }

    setSelectionNotice('');
    setSelectionMap((prev) => {
      const next = new Map(prev);
      if (next.has(asset.publicId)) {
        next.delete(asset.publicId);
        return next;
      }
      if (!multiple) {
        next.clear();
        next.set(asset.publicId, asset);
        return next;
      }
      if (next.size >= effectiveMaxSelect) {
        setSelectionNotice(
          `You can select up to ${effectiveMaxSelect} image${effectiveMaxSelect === 1 ? '' : 's'}.`
        );
        return prev;
      }
      next.set(asset.publicId, asset);
      return next;
    });
  };

  const handleConfirm = () => {
    if (selectedAssets.length === 0) return;
    onSelect?.(multiple ? selectedAssets : selectedAssets[0]);
    onClose?.();
  };

  return (
    <Dialog
      open={open}
      title={title}
      description={`Browsing managed "${purpose}" media assets. Only AVAILABLE assets without manual-review flags can be attached.`}
      onClose={onClose}
      maxWidthClass="max-w-4xl"
      zIndexClass="z-[60]"
    >
      {!isAdmin || forbidden ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Access restricted</p>
            <p className="mt-1 text-xs">
              Browsing and attaching managed media assets is restricted to Admin accounts.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Purpose + supported backend filters */}
          <div className="flex flex-wrap items-end gap-3 rounded-md border border-border bg-canvas/60 p-3">
            <div>
              <span className="mb-1 block text-xs font-medium text-ink-muted">Purpose</span>
              <Badge tone="accent">{purpose}</Badge>
            </div>

            <div className="min-w-[140px]">
              <label htmlFor={statusFilterId} className="mb-1 block text-xs font-medium text-ink">
                Status
              </label>
              <select
                id={statusFilterId}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="block w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                <option value="">All statuses</option>
                {MEDIA_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[160px]">
              <label htmlFor={reviewFilterId} className="mb-1 block text-xs font-medium text-ink">
                Manual Review
              </label>
              <select
                id={reviewFilterId}
                value={reviewFilter}
                onChange={(e) => {
                  setReviewFilter(e.target.value);
                  setPage(1);
                }}
                className="block w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                <option value="">All assets</option>
                <option value="false">Normal only</option>
                <option value="true">Needs manual review</option>
              </select>
            </div>

            <div className="ml-auto flex items-center gap-2">
              {(statusFilter || reviewFilter) ? (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('');
                    setReviewFilter('');
                    setPage(1);
                  }}
                  className="text-xs font-medium text-ink-muted underline underline-offset-2 hover:text-ink"
                >
                  Clear filters
                </button>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                onClick={loadAssets}
                disabled={loading}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            </div>
          </div>

          {selectionNotice ? (
            <div
              role="status"
              className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning"
            >
              {selectionNotice}
            </div>
          ) : null}

          {loading ? (
            <div role="status" aria-live="polite" className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-44 animate-pulse rounded-lg border border-border bg-subtle" />
              ))}
              <p className="sr-only">Loading media assets...</p>
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-xs text-danger"
            >
              <p className="font-semibold">Could not load media assets.</p>
              <p className="mt-1">{error}</p>
              <button
                type="button"
                onClick={loadAssets}
                className="mt-2 font-medium underline underline-offset-2"
              >
                Retry
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border py-10 text-center">
              <ImageIcon className="h-7 w-7 text-ink-muted/60" aria-hidden="true" />
              <p className="mt-2 text-sm font-medium text-ink">
                No {purpose} assets match these filters
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                Upload images in the Media Library or adjust the filters above.
              </p>
            </div>
          ) : (
            <div className="grid max-h-[380px] gap-3 overflow-y-auto pr-1 sm:grid-cols-3 lg:grid-cols-4">
              {items.map((asset) => {
                const blockReason = getAssetSelectionBlockReason(asset, {
                  expectedPurpose: purpose,
                  existingPublicIds: existingSet,
                });
                const isSelected = selectionMap.has(asset.publicId);
                const isDisabled = Boolean(blockReason);
                const isBroken = brokenUrls.has(asset.publicId);

                return (
                  <button
                    key={asset.publicId}
                    type="button"
                    disabled={isDisabled}
                    aria-pressed={isSelected}
                    aria-label={
                      isDisabled
                        ? `${asset.publicId} unavailable: ${blockReason}`
                        : `Select ${asset.publicId}`
                    }
                    onClick={() => toggleSelect(asset)}
                    className={`group flex flex-col overflow-hidden rounded-lg border text-left transition-colors focus:outline-none focus:ring-2 focus:ring-accent ${
                      isSelected
                        ? 'border-accent ring-1 ring-accent bg-accent-soft/20'
                        : isDisabled
                          ? 'cursor-not-allowed border-border bg-subtle/60 opacity-75'
                          : 'border-border bg-surface hover:border-accent/60'
                    }`}
                  >
                    <div className="relative flex h-28 w-full items-center justify-center bg-canvas">
                      {!isBroken && asset.url ? (
                        <img
                          src={asset.url}
                          alt={asset.publicId}
                          onError={() =>
                            setBrokenUrls((prev) => new Set(prev).add(asset.publicId))
                          }
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <ImageIcon className="h-5 w-5 text-ink-muted/60" aria-hidden="true" />
                      )}
                      {isSelected ? (
                        <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-white">
                          <Check className="h-3 w-3" aria-hidden="true" />
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-1 flex-col gap-1 p-2.5 text-[11px]">
                      <div className="flex flex-wrap gap-1">
                        <Badge tone={asset.status === 'AVAILABLE' ? 'success' : 'warning'}>
                          {asset.status}
                        </Badge>
                        {asset.deleteNeedsManualReview ? (
                          <Badge tone="danger">Manual Review</Badge>
                        ) : null}
                        {asset.deleteLastOutcomeAmbiguous ? (
                          <Badge tone="warning">Ambiguous</Badge>
                        ) : null}
                        {existingSet.has(asset.publicId) ? (
                          <Badge tone="neutral">Attached</Badge>
                        ) : null}
                      </div>
                      <p className="line-clamp-2 break-all font-mono text-[10px] text-ink">
                        {asset.publicId}
                      </p>
                      <p className="text-[10px] text-ink-muted">
                        {asset.width}×{asset.height} · {formatBytes(asset.bytes)}
                      </p>
                      {asset.createdAt ? (
                        <p className="text-[10px] text-ink-muted">
                          {formatUtcDateTime(asset.createdAt)}
                        </p>
                      ) : null}
                      {isDisabled ? (
                        <p className="mt-auto pt-1 text-[10px] font-medium text-danger">
                          {blockReason}
                        </p>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {!loading && !error && pagination ? (
            <Pagination pagination={pagination} onPageChange={setPage} disabled={loading} />
          ) : null}

          {/* Selected image preview strip */}
          {selectedAssets.length > 0 ? (
            <div className="rounded-md border border-accent/30 bg-accent-soft/20 p-3">
              <p className="text-xs font-semibold text-ink">
                Selected ({selectedAssets.length}
                {multiple ? ` / ${effectiveMaxSelect} max` : ''})
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {selectedAssets.map((asset) => (
                  <div
                    key={asset.publicId}
                    className="flex items-center gap-2 rounded border border-border bg-surface px-2 py-1 text-[11px]"
                  >
                    <img
                      src={asset.url}
                      alt={asset.publicId}
                      className="h-8 w-8 rounded object-cover"
                    />
                    <span className="max-w-[200px] truncate font-mono text-[10px] text-ink">
                      {asset.publicId}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={selectedAssets.length === 0}
              onClick={handleConfirm}
            >
              {multiple
                ? `Attach Selected (${selectedAssets.length})`
                : 'Use Selected Image'}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
