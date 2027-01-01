import { apiClient } from '../../services/apiClient.js';

/**
 * Media API wrappers strictly matching `server/src/modules/media/media.routes.js` (Admin-only).
 * Supported GET filters: `purpose`, `status`, `needsManualReview` ('true'|'false'), `page`, `limit`.
 * No free-text search parameter (`q`) exists on the backend.
 */
export function listMedia(
  { purpose, status, needsManualReview, page = 1, limit = 20 } = {},
  { signal } = {}
) {
  const query = {
    page,
    limit,
  };
  if (purpose) query.purpose = purpose;
  if (status) query.status = status;
  if (needsManualReview === true || needsManualReview === 'true') {
    query.needsManualReview = 'true';
  } else if (needsManualReview === false || needsManualReview === 'false') {
    query.needsManualReview = 'false';
  }
  return apiClient.get('/admin/media', { query, signal });
}

export function uploadMedia(file, purpose) {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('purpose', purpose);
  return apiClient.post('/admin/media/upload', formData);
}

export function deleteMedia(publicId) {
  return apiClient.delete('/admin/media', {
    body: { publicId },
  });
}
