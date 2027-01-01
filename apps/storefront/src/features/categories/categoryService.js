import { apiClient } from '../../services/apiClient.js';

export async function listCategories({ format = 'tree', parentId } = {}, signal = undefined) {
  return apiClient.get('/categories', {
    query: { format, parentId },
    signal,
    skipAuthRefresh: true,
  });
}

export async function getCategoryBySlug(slug, signal = undefined) {
  return apiClient.get(`/categories/${encodeURIComponent(slug)}`, {
    signal,
    skipAuthRefresh: true,
  });
}
