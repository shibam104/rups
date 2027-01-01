import { apiClient } from '../../services/apiClient.js';

/**
 * Inventory API wrappers strictly aligned with existing backend contracts
 * (`server/src/modules/inventory/inventory.routes.js`).
 * - Admin-only mutation: POST /admin/inventory/adjust
 * - Staff+ reads: GET /admin/inventory/low-stock, /transactions, /variants/:variantId/transactions
 */
export function adjustStock({ variantId, type, quantity, reason }) {
  return apiClient.post('/admin/inventory/adjust', {
    variantId,
    type,
    quantity,
    reason,
  });
}

export function listLowStockVariants({ page = 1, limit = 20 } = {}, { signal } = {}) {
  return apiClient.get('/admin/inventory/low-stock', {
    query: { page, limit },
    signal,
  });
}

export function listTransactions(
  { variantId, productId, orderId, type, page = 1, limit = 20 } = {},
  { signal } = {}
) {
  return apiClient.get('/admin/inventory/transactions', {
    query: {
      variantId: variantId || undefined,
      productId: productId || undefined,
      orderId: orderId || undefined,
      type: type || undefined,
      page,
      limit,
    },
    signal,
  });
}

export function getVariantHistory(
  { variantId, type, page = 1, limit = 20 },
  { signal } = {}
) {
  return apiClient.get(`/admin/inventory/variants/${encodeURIComponent(variantId)}/transactions`, {
    query: {
      type: type || undefined,
      page,
      limit,
    },
    signal,
  });
}
