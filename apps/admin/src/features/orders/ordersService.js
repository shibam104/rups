import { apiClient } from '../../services/apiClient.js';

/**
 * Admin & Staff order API wrappers strictly matching `server/src/modules/orders/order.routes.js`.
 * - Staff+: list, detail, advance status, collect
 * - Admin-only: cancel, mark-no-show
 * - Refund initiation is intentionally omitted from Phase 5E UI until GET /admin/orders/:orderId
 *   exposes provider IDs, orphan entries, and reconciliation status.
 */
export function listAdminOrders(
  { orderStatus, paymentStatus, paymentMethod, needsManualReview, q, page = 1, limit = 20 } = {},
  { signal } = {}
) {
  return apiClient.get('/admin/orders', {
    query: {
      orderStatus: orderStatus || undefined,
      paymentStatus: paymentStatus || undefined,
      paymentMethod: paymentMethod || undefined,
      needsManualReview:
        typeof needsManualReview === 'boolean' ? String(needsManualReview) : undefined,
      q: q || undefined,
      page,
      limit,
    },
    signal,
  });
}

export function getAdminOrderById(orderId, { signal } = {}) {
  return apiClient.get(`/admin/orders/${encodeURIComponent(orderId)}`, { signal });
}

export function advanceOrderStatus(orderId, orderStatus) {
  return apiClient.patch(`/admin/orders/${encodeURIComponent(orderId)}/status`, {
    orderStatus,
  });
}

export function collectOrder(orderId, { collectedMethod } = {}) {
  const body = collectedMethod ? { collectedMethod } : {};
  return apiClient.post(`/admin/orders/${encodeURIComponent(orderId)}/collect`, body);
}

export function adminCancelOrder(orderId, reason) {
  return apiClient.post(`/admin/orders/${encodeURIComponent(orderId)}/cancel`, {
    reason,
  });
}

export function markNoShow(orderId) {
  return apiClient.post(`/admin/orders/${encodeURIComponent(orderId)}/mark-no-show`);
}
