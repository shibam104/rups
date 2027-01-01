import { formatCatalogError } from '../catalog/catalogUtils.js';

export const MEDIA_PURPOSES = Object.freeze(['products', 'categories', 'brands']);
export const MEDIA_STATUSES = Object.freeze(['AVAILABLE', 'DELETING']);

export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_IMAGE_DIMENSION = 6000;
export const MAX_IMAGE_PIXELS = 25_000_000;

export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Returns the reason an asset cannot be selected for catalog attachment, or '' if eligible.
 * Mirrors backend `assertAndLockMediaAssets()` constraints plus manual-review safety.
 */
export function getAssetSelectionBlockReason(
  asset,
  { expectedPurpose = null, existingPublicIds = null } = {}
) {
  if (!asset || !asset.publicId || !asset.url) {
    return 'Asset metadata is incomplete.';
  }
  if (expectedPurpose && asset.purpose !== expectedPurpose) {
    return `Purpose mismatch (expected ${expectedPurpose}).`;
  }
  if (asset.status === 'DELETING') {
    return asset.deleteNeedsManualReview
      ? 'Deletion pending manual review — unavailable for attachment.'
      : 'Deletion in progress — unavailable for attachment.';
  }
  if (asset.status !== 'AVAILABLE') {
    return `Asset status "${asset.status || 'UNKNOWN'}" is unavailable for attachment.`;
  }
  if (asset.deleteNeedsManualReview) {
    return 'Asset is flagged for manual review — unavailable for attachment.';
  }
  if (existingPublicIds && existingPublicIds.has(asset.publicId)) {
    return 'Already attached.';
  }
  return '';
}

export function isAssetSelectableForAttachment(asset, options) {
  return getAssetSelectionBlockReason(asset, options) === '';
}

/**
 * Maps media deletion API errors clearly without masking 502/503 lifecycle distinctions
 * behind the generic 5xx message helper.
 */
export function formatMediaDeleteError(err) {
  const code = err?.code;
  if (code === 'MEDIA_ASSET_IN_USE') {
    const referencedBy = err?.details?.[0]?.referencedBy;
    return referencedBy
      ? `Cannot delete: this asset is currently referenced by a ${referencedBy} (including inactive or archived records). Remove that reference before deleting.`
      : 'Cannot delete: this asset is currently referenced by a catalog entity (including inactive or archived records). Remove all references before deleting.';
  }
  if (code === 'MEDIA_DELETE_IN_PROGRESS') {
    return 'Deletion is already in progress for this asset (status: DELETING). Wait for completion or recovery.';
  }
  if (code === 'MEDIA_DELETE_CONFLICT') {
    return 'Deletion claim was superseded by another operation. The media list has been refreshed — review the asset state before retrying.';
  }
  if (code === 'MEDIA_DELETE_FAILED') {
    return 'Media storage rejected deletion and the asset was flagged for manual review. Do not assume the asset was deleted.';
  }
  if (code === 'MEDIA_DELETE_AMBIGUOUS') {
    return 'Deletion outcome is ambiguous — remote deletion may have succeeded. The asset remains in DELETING for automatic recovery. Do not assume deletion completed.';
  }
  if (code === 'MEDIA_NOT_FOUND') {
    return 'Media asset was not found in the registry or storage.';
  }
  return formatCatalogError(err, 'Could not delete media asset. Do not assume deletion succeeded.');
}

/**
 * Client-side UX pre-check matching backend upload restrictions.
 * Security validation (magic bytes + Sharp full decode) remains strictly server-side.
 */
export function validateMediaFileClient(file) {
  if (!file) {
    return 'Select a JPEG, PNG, or WebP image file to upload.';
  }
  const lowerName = String(file.name || '').toLowerCase();
  if (file.type === 'image/svg+xml' || lowerName.endsWith('.svg')) {
    return 'SVG files are not allowed. Upload a JPEG, PNG, or WebP image.';
  }
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(file.type)) {
    return 'Unsupported file type. Only JPEG, PNG, and WebP images are accepted.';
  }
  if (file.size <= 0) {
    return 'The selected file is empty.';
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return 'Image exceeds the 5 MB maximum upload size.';
  }
  return '';
}

export function validatePublicIdClient(publicId) {
  const trimmed = String(publicId ?? '').trim();
  if (!trimmed) return 'publicId is required.';
  if (trimmed.length > 300) return 'publicId cannot exceed 300 characters.';
  if (trimmed.includes('..') || trimmed.startsWith('/')) {
    return 'Invalid publicId format.';
  }
  return '';
}
