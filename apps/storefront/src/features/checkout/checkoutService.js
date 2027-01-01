import { apiClient } from '../../services/apiClient.js';

export function generateIdempotencyKey() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Deterministic fingerprint for a logical checkout attempt.
 * Reuses the same Idempotency-Key ONLY while paymentMethod, pickupNotes,
 * guest contact details, and cart items remain identical.
 */
export function buildCheckoutFingerprint({
  isAuthenticated,
  paymentMethod,
  pickupNotes = '',
  guest = null,
  items = [],
}) {
  const normalizedItems = [...items]
    .map((item) => [String(item.variantId), Number(item.quantity)])
    .sort(([a], [b]) => a.localeCompare(b));

  return JSON.stringify({
    mode: isAuthenticated ? 'auth' : 'guest',
    paymentMethod,
    pickupNotes: String(pickupNotes || '').trim(),
    guest: isAuthenticated
      ? null
      : {
          name: String(guest?.name || '').trim(),
          email: String(guest?.email || '').trim().toLowerCase(),
          phone: String(guest?.phone || '').trim(),
        },
    items: normalizedItems,
  });
}

export async function createOrder({
  paymentMethod,
  pickupNotes,
  items,
  guest,
  idempotencyKey,
  isAuthenticated,
  signal,
}) {
  const body = { paymentMethod };
  const trimmedNotes = typeof pickupNotes === 'string' ? pickupNotes.trim() : '';
  if (trimmedNotes) {
    body.pickupNotes = trimmedNotes;
  }
  if (!isAuthenticated) {
    body.items = items.map((i) => ({ variantId: i.variantId, quantity: i.quantity }));
    body.guest = guest;
  }

  return apiClient.post('/orders', body, {
    headers: { 'Idempotency-Key': idempotencyKey },
    signal,
    skipAuthRefresh: !isAuthenticated,
  });
}

export async function getMyOrder(orderId, signal = undefined) {
  return apiClient.get(`/orders/${encodeURIComponent(orderId)}`, { signal });
}

export async function getGuestOrder(orderNumber, token, signal = undefined) {
  return apiClient.get('/orders/guest', {
    query: { orderNumber },
    headers: { 'X-Guest-Token': token },
    signal,
    skipAuthRefresh: true,
  });
}

export async function createRazorpayPaymentOrder({
  isAuthenticated,
  orderId,
  orderNumber,
  token,
  signal,
}) {
  const body = isAuthenticated ? { orderId } : { orderNumber, token };
  return apiClient.post('/payments/razorpay/create-order', body, {
    signal,
    skipAuthRefresh: !isAuthenticated,
  });
}

export async function verifyRazorpayPayment({
  isAuthenticated,
  orderId,
  orderNumber,
  token,
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature,
  signal,
}) {
  const body = isAuthenticated
    ? { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature }
    : { orderNumber, token, razorpayOrderId, razorpayPaymentId, razorpaySignature };

  return apiClient.post('/payments/razorpay/verify', body, {
    signal,
    skipAuthRefresh: !isAuthenticated,
  });
}
