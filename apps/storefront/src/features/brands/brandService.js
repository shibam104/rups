import { apiClient } from '../../services/apiClient.js';

export async function listBrands({ q } = {}, signal = undefined) {
  return apiClient.get('/brands', {
    query: { q: q || undefined },
    signal,
    skipAuthRefresh: true,
  });
}

export async function getBrandBySlug(slug, signal = undefined) {
  return apiClient.get(`/brands/${encodeURIComponent(slug)}`, {
    signal,
    skipAuthRefresh: true,
  });
}
