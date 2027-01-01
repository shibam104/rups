export const ORDER_STATUSES = Object.freeze([
  'PENDING_PAYMENT',
  'CONFIRMED',
  'PACKING',
  'READY_FOR_PICKUP',
  'COLLECTED',
  'CANCELLED',
  'EXPIRED',
]);

export const PAYMENT_STATUSES = Object.freeze([
  'PENDING',
  'PAID',
  'FAILED',
  'REFUND_PENDING',
  'REFUNDED',
  'VOID',
]);

export const PAYMENT_METHODS = Object.freeze(['RAZORPAY', 'PAY_AT_STORE']);

export const STORE_TENDER_METHODS = Object.freeze(['CASH', 'UPI', 'CARD']);

export const ORDER_STATUS_META = Object.freeze({
  PENDING_PAYMENT: { label: 'Pending Payment', tone: 'warning' },
  CONFIRMED: { label: 'Confirmed', tone: 'accent' },
  PACKING: { label: 'Packing', tone: 'accent' },
  READY_FOR_PICKUP: { label: 'Ready for Pickup', tone: 'success' },
  COLLECTED: { label: 'Collected', tone: 'success' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
});

export const PAYMENT_STATUS_META = Object.freeze({
  PENDING: { label: 'Pending', tone: 'warning' },
  PAID: { label: 'Paid', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  REFUND_PENDING: { label: 'Refund Pending', tone: 'warning' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
  VOID: { label: 'Void', tone: 'neutral' },
});

export const RESERVATION_STATUS_META = Object.freeze({
  RESERVED: { label: 'Reserved', tone: 'warning' },
  COMMITTED: { label: 'Committed', tone: 'success' },
  RELEASED: { label: 'Released', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
});

export const PAYMENT_RECORD_STATUS_META = Object.freeze({
  CREATED: { label: 'Created', tone: 'neutral' },
  PENDING: { label: 'Pending', tone: 'warning' },
  AUTHORIZED: { label: 'Authorized', tone: 'warning' },
  CAPTURED: { label: 'Captured', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  REFUND_PENDING: { label: 'Refund Pending', tone: 'warning' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
});

export const REFUND_STATUS_META = Object.freeze({
  NONE: { label: 'None', tone: 'neutral' },
  PENDING_REVIEW: { label: 'Pending Review', tone: 'warning' },
  REQUESTED: { label: 'Requested', tone: 'warning' },
  PROCESSING: { label: 'Processing', tone: 'warning' },
  PROCESSED: { label: 'Processed', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  UNKNOWN_PENDING_RECONCILIATION: { label: 'Unknown (Pending Reconciliation)', tone: 'danger' },
});

export function getStatusMeta(map, rawStatus) {
  if (rawStatus && map[rawStatus]) {
    return map[rawStatus];
  }
  return { label: rawStatus || 'Unknown', tone: 'neutral' };
}

export function getPaymentMethodLabel(method) {
  if (method === 'RAZORPAY') return 'Razorpay (Online)';
  if (method === 'PAY_AT_STORE') return 'Pay at Store';
  return method || 'Unknown';
}

const ALLOWED_FULFILLMENT = Object.freeze({
  CONFIRMED: ['PACKING', 'READY_FOR_PICKUP'],
  PACKING: ['READY_FOR_PICKUP'],
});

export function getAllowedFulfillmentTransitions(order) {
  if (!order) return [];
  return ALLOWED_FULFILLMENT[order.orderStatus] || [];
}

export function getCollectionEligibility(order) {
  if (!order || order.orderStatus !== 'READY_FOR_PICKUP') {
    return { eligible: false, needsTender: false };
  }
  if (order.paymentMethod === 'PAY_AT_STORE' && order.paymentStatus === 'PENDING') {
    return { eligible: true, needsTender: true };
  }
  if (order.paymentMethod === 'RAZORPAY' && order.paymentStatus === 'PAID') {
    return { eligible: true, needsTender: false };
  }
  return { eligible: false, needsTender: false };
}

export function canAdminCancelOrder(order, isAdmin) {
  if (!isAdmin || !order) return false;
  return !['COLLECTED', 'CANCELLED', 'EXPIRED'].includes(order.orderStatus);
}

export function canAdminMarkNoShow(order, isAdmin) {
  if (!isAdmin || !order) return false;
  return (
    order.orderStatus === 'READY_FOR_PICKUP' &&
    ['PENDING', 'FAILED'].includes(order.paymentStatus) &&
    order.reservationStatus === 'RESERVED'
  );
}

export function formatUtcDateTime(isoString) {
  if (!isoString) return '—';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '—';
  return (
    new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(dt) + ' UTC'
  );
}
