export function isObjectId(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value);
}

/**
 * Determines whether background polling should stop for an order.
 * Stops on any terminal, paid, failed, refunded, expired, cancelled, or manual-review state.
 */
export function shouldStopOrderPolling(order) {
  if (!order) return true;
  if (order.needsManualReview) return true;
  if (order.paymentMethod !== 'RAZORPAY') return true;
  if (['PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED', 'VOID'].includes(order.paymentStatus)) {
    return true;
  }
  if (
    ['CONFIRMED', 'PACKING', 'READY_FOR_PICKUP', 'COLLECTED', 'CANCELLED', 'EXPIRED'].includes(
      order.orderStatus
    )
  ) {
    return true;
  }
  return false;
}

export function isEligibleForOnlinePaymentRetry(order) {
  if (!order) return false;
  if (order.paymentMethod !== 'RAZORPAY') return false;
  if (order.needsManualReview) return false;
  if (order.orderStatus !== 'PENDING_PAYMENT') return false;
  if (order.reservationStatus !== 'RESERVED') return false;
  if (!['PENDING', 'FAILED'].includes(order.paymentStatus)) return false;
  if (order.reservationExpiresAt && new Date(order.reservationExpiresAt).getTime() <= Date.now()) {
    return false;
  }
  return true;
}

export function isEligibleForSelfCancel(order) {
  if (!order) return false;
  if (!['PENDING_PAYMENT', 'CONFIRMED', 'PACKING'].includes(order.orderStatus)) {
    return false;
  }
  if (!['PENDING', 'FAILED'].includes(order.paymentStatus)) {
    return false;
  }
  return true;
}

const ORDER_STATUS_META = Object.freeze({
  PENDING_PAYMENT: { label: 'Pending Payment', tone: 'warning' },
  CONFIRMED: { label: 'Confirmed', tone: 'success' },
  PACKING: { label: 'Packing', tone: 'accent' },
  READY_FOR_PICKUP: { label: 'Ready for Pickup', tone: 'success' },
  COLLECTED: { label: 'Collected', tone: 'success' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
  EXPIRED: { label: 'Expired', tone: 'warning' },
});

const PAYMENT_STATUS_META = Object.freeze({
  PENDING: { label: 'Pending', tone: 'warning' },
  PAID: { label: 'Paid', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  REFUND_PENDING: { label: 'Refund Pending', tone: 'warning' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
  VOID: { label: 'Void', tone: 'neutral' },
});

const RESERVATION_STATUS_META = Object.freeze({
  RESERVED: { label: 'Stock Reserved', tone: 'accent' },
  COMMITTED: { label: 'Allocated', tone: 'success' },
  RELEASED: { label: 'Released', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'warning' },
});

export function getOrderStatusMeta(status) {
  return ORDER_STATUS_META[status] || { label: status || 'Unknown', tone: 'neutral' };
}

export function getPaymentStatusMeta(status) {
  return PAYMENT_STATUS_META[status] || { label: status || 'Unknown', tone: 'neutral' };
}

export function getReservationStatusMeta(status) {
  return RESERVATION_STATUS_META[status] || { label: status || 'Unknown', tone: 'neutral' };
}

const orderDateFormatter = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function formatOrderDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return orderDateFormatter.format(date);
}

export function getOrderDisplayState(order, { verificationReceived = false } = {}) {
  if (!order) {
    return {
      tone: 'neutral',
      badge: 'Loading',
      title: 'Order status unavailable',
      description: 'We could not load the latest order details.',
    };
  }

  if (order.orderStatus === 'CANCELLED') {
    const refundNote =
      order.paymentStatus === 'REFUND_PENDING'
        ? ' Your payment is marked for refund review.'
        : order.paymentStatus === 'REFUNDED'
          ? ' Your payment has been refunded.'
          : '';
    return {
      tone: 'danger',
      badge: 'Cancelled',
      title: 'Order cancelled',
      description: `This order has been cancelled.${order.cancelledReason ? ` Reason: ${order.cancelledReason}.` : ''}${refundNote}`,
    };
  }

  if (order.orderStatus === 'EXPIRED' || order.reservationStatus === 'EXPIRED') {
    const refundNote =
      order.paymentStatus === 'REFUND_PENDING'
        ? ' A payment was received after expiry and is queued for review/refund.'
        : ' Please return to your shopping bag and place a new order.';
    return {
      tone: 'warning',
      badge: 'Expired',
      title: 'Reservation expired',
      description: `The pickup reservation window for this order has expired.${refundNote}`,
    };
  }

  if (order.paymentStatus === 'REFUNDED') {
    return {
      tone: 'neutral',
      badge: 'Refunded',
      title: 'Payment refunded',
      description: 'Your refund for this order has been completed.',
    };
  }

  if (order.paymentStatus === 'REFUND_PENDING') {
    return {
      tone: 'warning',
      badge: 'Refund Pending',
      title: 'Payment outcome requires review',
      description: 'A refund is currently pending review. Please do not pay again.',
    };
  }

  if (order.needsManualReview) {
    return {
      tone: 'warning',
      badge: 'Under Review',
      title: 'Payment outcome requires further confirmation',
      description:
        'Our store team is confirming this payment. Please do not pay again and keep your order number handy.',
    };
  }

  if (order.orderStatus === 'COLLECTED') {
    return {
      tone: 'success',
      badge: 'Collected',
      title: 'Order collected',
      description: 'This order has been collected from the store counter.',
    };
  }

  if (order.paymentMethod === 'PAY_AT_STORE') {
    if (order.orderStatus === 'READY_FOR_PICKUP') {
      return {
        tone: 'success',
        badge: 'Ready for Pickup',
        title: 'Ready for pickup — Pay at Store',
        description:
          'Your order is packed and waiting at the store counter. Please pay when you collect your items.',
      };
    }
    if (order.orderStatus === 'PACKING') {
      return {
        tone: 'accent',
        badge: 'Packing',
        title: 'Packing for pickup — Pay at Store',
        description:
          'Our store team is preparing your items for pickup. Payment is due at the store counter on collection.',
      };
    }
    return {
      tone: 'success',
      badge: 'Payment Pending',
      title: 'Order confirmed — Pay at Store',
      description:
        'Your items are reserved for pickup. Payment is due at the physical store counter when you collect your order.',
    };
  }

  if (order.paymentStatus === 'PAID') {
    return {
      tone: 'success',
      badge: 'Paid',
      title: 'Online payment confirmed',
      description:
        order.orderStatus === 'READY_FOR_PICKUP'
          ? 'Your paid order is packed and ready for collection at the store.'
          : 'Your payment has been confirmed and your order is being prepared for pickup.',
    };
  }

  if (order.paymentStatus === 'FAILED') {
    return {
      tone: 'danger',
      badge: 'Payment Failed',
      title: 'Payment failed',
      description: isEligibleForOnlinePaymentRetry(order)
        ? 'Your last payment attempt failed. You can retry online payment before your reservation expires.'
        : 'Your payment failed and this order can no longer be retried. Please return to your bag to start a new order.',
    };
  }

  if (verificationReceived) {
    return {
      tone: 'warning',
      badge: 'Confirmation Pending',
      title: 'Payment verification received — confirmation pending',
      description:
        'We received your payment verification response. Final confirmation is still pending from our payment provider webhook.',
    };
  }

  return {
    tone: 'warning',
    badge: 'Payment Pending',
    title: 'Online payment pending',
    description:
      'Your pickup reservation is held temporarily while waiting for online payment completion.',
  };
}
