import { apiClient } from '../../services/apiClient.js';

export const PRODUCT_SORT_OPTIONS = Object.freeze([
  { value: 'newest', label: 'Newest Arrivals' },
  { value: 'price_asc', label: 'Price: Low to High' },
  { value: 'price_desc', label: 'Price: High to Low' },
  { value: 'name_asc', label: 'Name: A to Z' },
]);

export const VALID_SORT_VALUES = new Set(PRODUCT_SORT_OPTIONS.map((o) => o.value));

/**
 * Fetches paginated public products from GET /api/v1/products.
 * `minPrice` and `maxPrice` must already be integer paise (or undefined).
 */
export async function listProducts(params = {}, signal = undefined) {
  const query = {
    q: params.q || undefined,
    category: params.category || undefined,
    brand: params.brand || undefined,
    minPrice: Number.isInteger(params.minPrice) ? params.minPrice : undefined,
    maxPrice: Number.isInteger(params.maxPrice) ? params.maxPrice : undefined,
    inStock: params.inStock === true ? 'true' : undefined,
    sort: VALID_SORT_VALUES.has(params.sort) ? params.sort : 'newest',
    page: params.page && params.page >= 1 ? params.page : 1,
    limit: params.limit && params.limit >= 1 ? params.limit : 12,
  };

  return apiClient.get('/products', { query, signal, skipAuthRefresh: true });
}

export async function getProductBySlug(slug, signal = undefined) {
  return apiClient.get(`/products/${encodeURIComponent(slug)}`, {
    signal,
    skipAuthRefresh: true,
  });
}
