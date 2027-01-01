import { apiClient } from '../../services/apiClient.js';

/**
 * Catalog API service strictly matching existing backend routes & RBAC:
 * - Admin (`isAdmin === true`): `/api/v1/admin/{categories,brands,products,variants}`
 * - Staff (`isAdmin === false`): read-only public endpoints `/api/v1/{categories,brands,products}`
 *   so Staff can browse active catalog without weakening backend `requireAdmin` RBAC.
 * - Never sends `stockQuantity`, `reservedQuantity`, or `availableQuantity`.
 */

// --- Categories ---
export function listCategories(
  { isAdmin = false, format = 'flat', isActive, parentId, q } = {},
  { signal } = {}
) {
  if (!isAdmin) {
    return apiClient.get('/categories', {
      query: { format, parentId },
      signal,
    });
  }
  return apiClient.get('/admin/categories', {
    query: {
      format,
      isActive: typeof isActive === 'boolean' ? String(isActive) : undefined,
      parentId,
      q,
    },
    signal,
  });
}

export function createCategory(payload) {
  return apiClient.post('/admin/categories', payload);
}

export function updateCategory(id, payload) {
  return apiClient.patch(`/admin/categories/${encodeURIComponent(id)}`, payload);
}

export function deleteCategory(id) {
  return apiClient.delete(`/admin/categories/${encodeURIComponent(id)}`);
}

// --- Brands ---
export function listBrands(
  { isAdmin = false, page = 1, limit = 50, isActive, q } = {},
  { signal } = {}
) {
  if (!isAdmin) {
    return apiClient.get('/brands', {
      query: { q },
      signal,
    });
  }
  return apiClient.get('/admin/brands', {
    query: {
      page,
      limit,
      isActive: typeof isActive === 'boolean' ? String(isActive) : undefined,
      q,
    },
    signal,
  });
}

export function createBrand(payload) {
  return apiClient.post('/admin/brands', payload);
}

export function updateBrand(id, payload) {
  return apiClient.patch(`/admin/brands/${encodeURIComponent(id)}`, payload);
}

export function deleteBrand(id) {
  return apiClient.delete(`/admin/brands/${encodeURIComponent(id)}`);
}

// --- Products ---
export function listProducts(
  {
    isAdmin = false,
    q,
    categoryId,
    brandId,
    categorySlug,
    brandSlug,
    isActive,
    isArchived,
    page = 1,
    limit = 20,
  } = {},
  { signal } = {}
) {
  if (!isAdmin) {
    return apiClient.get('/products', {
      query: {
        q,
        category: categorySlug,
        brand: brandSlug,
        page,
        limit,
        sort: 'newest',
      },
      signal,
    });
  }
  return apiClient.get('/admin/products', {
    query: {
      q,
      categoryId,
      brandId,
      isActive: typeof isActive === 'boolean' ? String(isActive) : undefined,
      isArchived: typeof isArchived === 'boolean' ? String(isArchived) : undefined,
      page,
      limit,
    },
    signal,
  });
}

export function getProductDetail({ isAdmin = false, identifier }, { signal } = {}) {
  const encoded = encodeURIComponent(identifier);
  if (!isAdmin) {
    return apiClient.get(`/products/${encoded}`, { signal });
  }
  return apiClient.get(`/admin/products/${encoded}`, { signal });
}

export function createProduct(payload) {
  return apiClient.post('/admin/products', payload);
}

export function updateProduct(id, payload) {
  return apiClient.patch(`/admin/products/${encodeURIComponent(id)}`, payload);
}

export function archiveProduct(id) {
  return apiClient.post(`/admin/products/${encodeURIComponent(id)}/archive`);
}

export function restoreProduct(id) {
  return apiClient.post(`/admin/products/${encodeURIComponent(id)}/restore`);
}

// --- Product Variants ---
export function listProductVariants(productId, { signal } = {}) {
  return apiClient.get(`/admin/products/${encodeURIComponent(productId)}/variants`, { signal });
}

export function addVariant(productId, payload) {
  return apiClient.post(`/admin/products/${encodeURIComponent(productId)}/variants`, payload);
}

export function updateVariant(variantId, payload) {
  return apiClient.patch(`/admin/variants/${encodeURIComponent(variantId)}`, payload);
}

export function archiveVariant(variantId) {
  return apiClient.post(`/admin/variants/${encodeURIComponent(variantId)}/archive`);
}

export function restoreVariant(variantId) {
  return apiClient.post(`/admin/variants/${encodeURIComponent(variantId)}/restore`);
}
