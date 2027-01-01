import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Copy,
  Image as ImageIcon,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { isAdminRole } from '../features/auth/roles.js';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Pagination,
} from '../components/ui/index.js';
import { formatCatalogError } from '../features/catalog/catalogUtils.js';
import { formatUtcDateTime } from '../features/orders/orderConstants.js';
import {
  MEDIA_PURPOSES,
  MEDIA_STATUSES,
  formatBytes,
  formatMediaDeleteError,
  validatePublicIdClient,
} from '../features/media/mediaConstants.js';
import { deleteMedia, listMedia } from '../features/media/mediaService.js';
import { MediaUploadSection } from '../features/media/MediaUploadSection.jsx';

const PAGE_LIMIT = 20;
const REFRESH_ON_DELETE_ERROR_CODES = new Set([
  'MEDIA_DELETE_FAILED',
  'MEDIA_DELETE_AMBIGUOUS',
  'MEDIA_DELETE_CONFLICT',
  'MEDIA_DELETE_IN_PROGRESS',
  'MEDIA_NOT_FOUND',
]);

export function MediaPage() {
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);

  const purposeFilterId = useId();
  const statusFilterId = useId();
  const reviewFilterId = useId();
  const manualPublicIdInput = useId();

  const [purposeFilter, setPurposeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [reviewFilter, setReviewFilter] = useState('');
  const [page, setPage] = useState(1);
  const [refreshTick, setRefreshTick] = useState(0);

  const [assets, setAssets] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);

  const [brokenUrls, setBrokenUrls] = useState(() => new Set());
  const [manualPublicId, setManualPublicId] = useState('');
  const [manualError, setManualError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [deleteDialog, setDeleteDialog] = useState({
    open: false,
    publicId: '',
    loading: false,
    error: '',
  });

  const abortRef = useRef(null);
  const seqRef = useRef(0);
  const deleteLockRef = useRef(false);

  const loadMedia = useCallback(async () => {
    if (!isAdmin) return;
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
          purpose: purposeFilter || undefined,
          status: statusFilter || undefined,
          needsManualReview: reviewFilter || undefined,
          page,
          limit: PAGE_LIMIT,
        },
        { signal: controller.signal }
      );
      if (seq !== seqRef.current) return;
      setAssets(Array.isArray(res.data) ? res.data : []);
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
      setAssets([]);
      setPagination(null);
      setLoading(false);
    }
  }, [isAdmin, purposeFilter, statusFilter, reviewFilter, page]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    loadMedia();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [isAdmin, loadMedia, refreshTick]);

  const triggerRefresh = useCallback((resetToFirstPage = false) => {
    if (resetToFirstPage && page !== 1) {
      setPage(1);
    } else {
      setRefreshTick((n) => n + 1);
    }
  }, [page]);

  const hasActiveFilters = Boolean(purposeFilter || statusFilter || reviewFilter);

  const handleUploaded = (asset) => {
    const hiddenByFilter =
      (purposeFilter && purposeFilter !== asset.purpose) ||
      (statusFilter && statusFilter !== 'AVAILABLE') ||
      reviewFilter === 'true';

    setFeedback({
      type: 'success',
      text: hiddenByFilter
        ? `Uploaded ${asset.publicId} (${asset.format?.toUpperCase() || 'image'}, ${asset.width}×${asset.height}). It may be hidden by your active filters.`
        : `Uploaded ${asset.publicId} (${asset.format?.toUpperCase() || 'image'}, ${asset.width}×${asset.height}). It is now available in the Media Library and catalog Media Picker.`,
    });
    triggerRefresh(true);
  };

  const handleCopy = async (label, text) => {
    try {
      await navigator.clipboard?.writeText(text);
      setFeedback({ type: 'success', text: `Copied ${label} to clipboard.` });
    } catch {
      setFeedback({ type: 'error', text: `Could not copy ${label} automatically.` });
    }
  };

  const openDeleteByPublicId = (rawId) => {
    const err = validatePublicIdClient(rawId);
    if (err) {
      setManualError(err);
      return;
    }
    setManualError('');
    setDeleteDialog({
      open: true,
      publicId: rawId.trim(),
      loading: false,
      error: '',
    });
  };

  const handleConfirmDelete = async () => {
    if (deleteLockRef.current || !deleteDialog.publicId) return;
    deleteLockRef.current = true;
    setDeleteDialog((prev) => ({ ...prev, loading: true, error: '' }));

    const targetId = deleteDialog.publicId;
    try {
      await deleteMedia(targetId);
      setManualPublicId((prev) => (prev.trim() === targetId ? '' : prev));
      setDeleteDialog({ open: false, publicId: '', loading: false, error: '' });
      setFeedback({
        type: 'success',
        text: `Deleted media asset "${targetId}" from Cloudinary and the asset registry.`,
      });
      triggerRefresh(false);
    } catch (err) {
      if (err?.status === 403) {
        setForbidden(true);
      }
      setDeleteDialog((prev) => ({
        ...prev,
        loading: false,
        error: formatMediaDeleteError(err),
      }));
      if (REFRESH_ON_DELETE_ERROR_CODES.has(err?.code)) {
        triggerRefresh(false);
      }
    } finally {
      deleteLockRef.current = false;
    }
  };

  if (!isAdmin || forbidden) {
    return (
      <div className="space-y-6">
        <div className="border-b border-border pb-5">
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">Media Library</h1>
        </div>
        <Card>
          <div
            role="alert"
            className="flex items-start gap-3 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Access restricted</p>
              <p className="mt-1 text-xs">
                Media library browsing, uploads, and asset deletion are restricted to Admin accounts.
              </p>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">Media Library</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
            Browse, filter, upload, and safely delete managed JPEG, PNG, and WebP assets stored in
            Cloudinary. Attach eligible assets directly from Category, Brand, Product, and Variant
            forms.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => triggerRefresh(false)}
          disabled={loading}
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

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

      <MediaUploadSection onUploaded={handleUploaded} />

      {/* Server-backed Media Registry */}
      <Card>
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
          <div>
            <h2 className="font-display text-2xl font-semibold text-ink">
              Managed Assets Registry
              {!loading && pagination ? ` (${pagination.total})` : ''}
            </h2>
            <p className="mt-1 text-xs text-ink-muted">
              Environment-scoped records from <code>GET /api/v1/admin/media</code>. Assets in{' '}
              <code>DELETING</code> or flagged for manual review cannot be attached to catalog
              items.
            </p>
          </div>
        </div>

        {/* Supported backend filters only (no text search exists on backend) */}
        <div className="mt-4 flex flex-wrap items-end gap-3 rounded-md border border-border bg-canvas/50 p-3.5">
          <div className="min-w-[140px]">
            <label htmlFor={purposeFilterId} className="mb-1 block text-xs font-medium text-ink">
              Purpose
            </label>
            <select
              id={purposeFilterId}
              value={purposeFilter}
              onChange={(e) => {
                setPurposeFilter(e.target.value);
                setPage(1);
              }}
              className="block w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">All purposes</option>
              {MEDIA_PURPOSES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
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

          <div className="min-w-[170px]">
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
              <option value="true">Needs manual review</option>
              <option value="false">Normal only</option>
            </select>
          </div>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={() => {
                setPurposeFilter('');
                setStatusFilter('');
                setReviewFilter('');
                setPage(1);
              }}
              className="ml-auto text-xs font-medium text-accent underline underline-offset-2"
            >
              Clear filters
            </button>
          ) : null}
        </div>

        <div className="mt-4">
          {loading ? (
            <div role="status" aria-live="polite" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-64 animate-pulse rounded-lg border border-border bg-subtle"
                />
              ))}
              <p className="sr-only">Loading media assets...</p>
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-md border border-danger/25 bg-danger-soft px-4 py-5 text-sm text-danger"
            >
              <p className="font-semibold">Media library could not be loaded.</p>
              <p className="mt-1 text-xs">{error}</p>
              <button
                type="button"
                onClick={() => triggerRefresh(false)}
                className="mt-3 text-xs font-medium underline underline-offset-2"
              >
                Try again
              </button>
            </div>
          ) : assets.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border py-12 text-center">
              <ImageIcon className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium text-ink">
                {hasActiveFilters ? 'No media assets match the selected filters' : 'No media assets found'}
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                {hasActiveFilters
                  ? 'Try clearing or changing your purpose, status, or manual-review filters.'
                  : 'Upload your first product, category, or brand image above.'}
              </p>
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={() => {
                    setPurposeFilter('');
                    setStatusFilter('');
                    setReviewFilter('');
                    setPage(1);
                  }}
                  className="mt-3 text-xs font-medium text-accent underline underline-offset-2"
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {assets.map((asset) => {
                const isBroken = brokenUrls.has(asset.publicId);
                const isDeleting = asset.status === 'DELETING';
                const hasDeletionDetails =
                  isDeleting ||
                  asset.deleteNeedsManualReview ||
                  asset.deleteLastOutcomeAmbiguous ||
                  asset.deleteAttemptCount > 0 ||
                  Boolean(asset.deleteLastErrorCode);

                return (
                  <div
                    key={asset.id || asset.publicId}
                    className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface"
                  >
                    <div className="flex h-44 items-center justify-center bg-canvas">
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
                        <div className="flex flex-col items-center text-xs text-ink-muted">
                          <ImageIcon className="h-6 w-6" aria-hidden="true" />
                          <span className="mt-1">Preview unavailable</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col gap-2 p-3.5 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="accent">{asset.purpose}</Badge>
                        <Badge tone={asset.status === 'AVAILABLE' ? 'success' : 'warning'}>
                          {asset.status}
                        </Badge>
                        <Badge tone="neutral">{String(asset.format || '').toUpperCase()}</Badge>
                        {asset.deleteNeedsManualReview ? (
                          <Badge tone="danger">Manual Review</Badge>
                        ) : null}
                        {asset.deleteLastOutcomeAmbiguous ? (
                          <Badge tone="warning">Ambiguous</Badge>
                        ) : null}
                      </div>

                      <p className="break-all font-mono text-[11px] text-ink">{asset.publicId}</p>
                      <p className="text-ink-muted">
                        {asset.width} × {asset.height} px · {formatBytes(asset.bytes)}
                        {asset.environment ? ` · ${asset.environment}` : ''}
                      </p>
                      <p className="text-[11px] text-ink-muted">
                        Created: {formatUtcDateTime(asset.createdAt)}
                      </p>

                      {hasDeletionDetails ? (
                        <div className="rounded border border-warning/25 bg-warning-soft/50 px-2.5 py-2 text-[11px] text-ink">
                          <p className="font-medium">Deletion Lifecycle</p>
                          <p className="mt-0.5 text-ink-muted">
                            Attempts: {asset.deleteAttemptCount || 0}
                            {asset.deleteLastErrorCode ? ` · Error: ${asset.deleteLastErrorCode}` : ''}
                          </p>
                          {asset.deleteNextRetryAt ? (
                            <p className="text-ink-muted">
                              Next retry: {formatUtcDateTime(asset.deleteNextRetryAt)}
                            </p>
                          ) : null}
                          {asset.deleteClaimedAt ? (
                            <p className="text-ink-muted">
                              Claimed: {formatUtcDateTime(asset.deleteClaimedAt)}
                            </p>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
                        <button
                          type="button"
                          onClick={() => handleCopy('URL', asset.url)}
                          className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Copy URL</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopy('publicId', asset.publicId)}
                          className="inline-flex items-center gap-1 font-medium text-ink-muted hover:text-ink"
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Copy ID</span>
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => openDeleteByPublicId(asset.publicId)}
                          title={
                            isDeleting
                              ? asset.deleteNeedsManualReview
                                ? 'Deletion flagged for manual review'
                                : 'Deletion already in progress / pending recovery'
                              : undefined
                          }
                          className={`ml-auto inline-flex items-center gap-1 font-medium ${
                            isDeleting
                              ? 'cursor-not-allowed text-ink-muted/60'
                              : 'text-danger hover:underline'
                          }`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {isDeleting
                              ? asset.deleteNeedsManualReview
                                ? 'Needs Review'
                                : 'Deleting'
                              : 'Delete'}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {!loading && !error && pagination ? (
          <div className="mt-4">
            <Pagination pagination={pagination} onPageChange={setPage} disabled={loading} />
          </div>
        ) : null}
      </Card>

      {/* Delete an existing managed asset by publicId */}
      <Card>
        <div className="border-b border-border pb-4">
          <h2 className="font-display text-2xl font-semibold text-ink">
            Delete Managed Asset by publicId
          </h2>
          <p className="mt-1 text-xs text-ink-muted">
            Deletion executes through the backend&apos;s transactional reference check and
            fenced <code>AVAILABLE → DELETING</code> workflow. Assets referenced by any product,
            variant, category, or brand (including inactive or archived records) are rejected with
            HTTP 409.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            openDeleteByPublicId(manualPublicId);
          }}
          noValidate
          className="mt-4 flex flex-wrap items-end gap-3"
        >
          <div className="min-w-[260px] flex-1">
            <Input
              id={manualPublicIdInput}
              label="Cloudinary publicId"
              value={manualPublicId}
              onChange={(e) => {
                setManualPublicId(e.target.value);
                setManualError('');
              }}
              placeholder="e.g. prod/products/550e8400-e29b-41d4-a716-446655440000"
              error={manualError}
            />
          </div>
          <Button type="submit" variant="danger">
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>Delete Asset</span>
          </Button>
        </form>
      </Card>

      <ConfirmDialog
        open={deleteDialog.open}
        title="Permanently Delete Media Asset"
        message={`Delete "${deleteDialog.publicId}" from Cloudinary and the media registry? This action is permanent and will be blocked if any catalog entity (active, inactive, or archived) references this asset.`}
        confirmLabel="Permanently Delete"
        confirmVariant="danger"
        loading={deleteDialog.loading}
        error={deleteDialog.error}
        onConfirm={handleConfirmDelete}
        onClose={() =>
          setDeleteDialog({ open: false, publicId: '', loading: false, error: '' })
        }
      />
    </div>
  );
}
