import { apiClient } from '../../services/apiClient.js';
import { getGuestOrder, getMyOrder } from '../checkout/checkoutService.js';

export { getGuestOrder, getMyOrder };

export const ORDER_STATUS_FILTER_OPTIONS = Object.freeze([
  { value: '', label: 'All statuses' },
  { value: 'PENDING_PAYMENT', label: 'Pending Payment' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'PACKING', label: 'Packing' },
  { value: 'READY_FOR_PICKUP', label: 'Ready for Pickup' },
  { value: 'COLLECTED', label: 'Collected' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'EXPIRED', label: 'Expired' },
]);

export async function listMyOrders({ page = 1, limit = 10, orderStatus = '' } = {}, signal = undefined) {
  const query = {
    page: page >= 1 ? page : 1,
    limit: limit >= 1 && limit <= 100 ? limit : 10,
    ...(orderStatus ? { orderStatus } : {}),
  };
  return apiClient.get('/orders', { query, signal });
}

export async function cancelMyOrder(orderId, reason = '', signal = undefined) {
  const trimmed = typeof reason === 'string' ? reason.trim() : '';
  const body = trimmed ? { reason: trimmed } : {};
  return apiClient.post(`/orders/${encodeURIComponent(orderId)}/cancel`, body, { signal });
}

/**
 * Cancels an eligible unpaid guest order using the backend's request-body token contract.
 * Never places the guest token in query parameters, URLs, or logs.
 */
export async function cancelGuestOrder({ orderNumber, token, reason = '' }, signal = undefined) {
  const trimmed = typeof reason === 'string' ? reason.trim() : '';
  const body = {
    orderNumber,
    token,
    ...(trimmed ? { reason: trimmed } : {}),
  };
  return apiClient.post('/orders/guest/cancel', body, {
    signal,
    skipAuthRefresh: true,
  });
}

export function getOrderActionErrorMessage(err, fallback = 'Unable to complete this action right now.') {
  switch (err?.code) {
    case 'ORDER_ALREADY_COLLECTED':
      return 'This order has already been collected and cannot be cancelled.';
    case 'CANNOT_CANCEL_READY_ORDER':
      return 'Orders ready for pickup cannot be cancelled online. Please contact the store directly.';
    case 'CANNOT_SELF_CANCEL_PAID_ORDER':
      return 'Paid orders cannot be cancelled online. Please contact the store for assistance.';
    case 'INVALID_ORDER_TRANSITION':
      return 'This order can no longer be cancelled because its status has changed.';
    case 'NOT_FOUND':
      return 'Order not found or access could not be verified.';
    default:
      if (err?.isNetworkError) {
        return 'Unable to reach the store right now. Please check your connection and try again.';
      }
      if (err?.status >= 500) {
        return 'Our store service encountered a temporary issue. Please try again shortly.';
      }
      return err?.message || fallback;
  }
}
