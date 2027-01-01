import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCheckoutFingerprint,
  generateIdempotencyKey,
  getGuestOrder,
} from '../features/checkout/checkoutService.js';
import {
  CHECKOUT_IDEMPOTENCY_STORAGE_KEY,
  clearCheckoutIdempotencyKey,
  getOrPersistCheckoutIdempotencyKey,
} from '../features/checkout/checkoutIdempotencyStorage.js';
import {
  GUEST_ORDERS_STORAGE_KEY,
  getGuestOrderToken,
  removeGuestOrderToken,
  saveGuestOrderToken,
} from '../features/checkout/guestOrderStorage.js';
import {
  __resetRazorpayLoaderForTests,
  loadRazorpaySdk,
} from '../features/checkout/razorpaySdk.js';
import {
  getOrderDisplayState,
  isEligibleForOnlinePaymentRetry,
  shouldStopOrderPolling,
} from '../features/checkout/orderStatus.js';

describe('Checkout helpers, guest storage, SDK loader & order status (Milestone 4E)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    __resetRazorpayLoaderForTests();
    delete window.Razorpay;
    document.head.querySelectorAll('script[src*="razorpay"]').forEach((s) => s.remove());
  });

  it('generates random idempotency keys and changes fingerprint whenever payload changes', () => {
    const k1 = generateIdempotencyKey();
    const k2 = generateIdempotencyKey();
    expect(k1.length).toBeGreaterThanOrEqual(16);
    expect(k1).not.toBe(k2);

    const base = buildCheckoutFingerprint({
      isAuthenticated: false,
      paymentMethod: 'PAY_AT_STORE',
      pickupNotes: 'Call on arrival',
      guest: { name: 'Asha', email: 'asha@example.com', phone: '+919876543210' },
      items: [{ variantId: 'b', quantity: 1 }, { variantId: 'a', quantity: 2 }],
    });
    const reordered = buildCheckoutFingerprint({
      isAuthenticated: false,
      paymentMethod: 'PAY_AT_STORE',
      pickupNotes: 'Call on arrival',
      guest: { name: 'Asha', email: 'ASHA@example.com', phone: '+919876543210' },
      items: [{ variantId: 'a', quantity: 2 }, { variantId: 'b', quantity: 1 }],
    });
    const changedMethod = buildCheckoutFingerprint({
      isAuthenticated: false,
      paymentMethod: 'RAZORPAY',
      pickupNotes: 'Call on arrival',
      guest: { name: 'Asha', email: 'asha@example.com', phone: '+919876543210' },
      items: [{ variantId: 'a', quantity: 2 }, { variantId: 'b', quantity: 1 }],
    });
    const changedContact = buildCheckoutFingerprint({
      isAuthenticated: false,
      paymentMethod: 'PAY_AT_STORE',
      pickupNotes: 'Call on arrival',
      guest: { name: 'Asha', email: 'other@example.com', phone: '+919876543210' },
      items: [{ variantId: 'a', quantity: 2 }, { variantId: 'b', quantity: 1 }],
    });
    const changedItems = buildCheckoutFingerprint({
      isAuthenticated: false,
      paymentMethod: 'PAY_AT_STORE',
      pickupNotes: 'Call on arrival',
      guest: { name: 'Asha', email: 'asha@example.com', phone: '+919876543210' },
      items: [{ variantId: 'a', quantity: 3 }, { variantId: 'b', quantity: 1 }],
    });

    expect(base).toBe(reordered);
    expect(base).not.toBe(changedMethod);
    expect(base).not.toBe(changedContact);
    expect(base).not.toBe(changedItems);
  });

  it('stores guest order tokens strictly in tab-scoped sessionStorage (never localStorage)', () => {
    expect(saveGuestOrderToken('ORD-2026-0001', 'a'.repeat(64))).toBe(true);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem(GUEST_ORDERS_STORAGE_KEY)).toContain('ORD-2026-0001');
    expect(getGuestOrderToken('ORD-2026-0001')).toBe('a'.repeat(64));
    expect(getGuestOrderToken('ORD-UNKNOWN')).toBeNull();

    removeGuestOrderToken('ORD-2026-0001');
    expect(getGuestOrderToken('ORD-2026-0001')).toBeNull();
  });

  it('deduplicates Razorpay SDK script injection and recovers cleanly after load failure', async () => {
    const p1 = loadRazorpaySdk();
    const p2 = loadRazorpaySdk();
    const scripts = document.head.querySelectorAll('script[src*="checkout.razorpay.com"]');
    expect(scripts).toHaveLength(1);

    // Simulate script failure -> allows retry
    scripts[0].dispatchEvent(new Event('error'));
    await expect(p1).rejects.toThrow(/unable to load razorpay/i);
    await expect(p2).rejects.toThrow(/unable to load razorpay/i);

    const p3 = loadRazorpaySdk();
    const retryScripts = document.head.querySelectorAll('script[src*="checkout.razorpay.com"]');
    expect(retryScripts).toHaveLength(1);
    window.Razorpay = function MockRazorpay() {};
    retryScripts[0].dispatchEvent(new Event('load'));
    await expect(p3).resolves.toBe(window.Razorpay);
  });

  it('maps backend order/payment/reservation statuses accurately without inventing payment success', () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();

    expect(
      getOrderDisplayState({
        paymentMethod: 'PAY_AT_STORE',
        orderStatus: 'CONFIRMED',
        paymentStatus: 'PENDING',
        reservationStatus: 'RESERVED',
      }).title
    ).toMatch(/Pay at Store/i);

    expect(
      getOrderDisplayState(
        {
          paymentMethod: 'RAZORPAY',
          orderStatus: 'PENDING_PAYMENT',
          paymentStatus: 'PENDING',
          reservationStatus: 'RESERVED',
          reservationExpiresAt: future,
        },
        { verificationReceived: true }
      ).title
    ).toMatch(/confirmation pending/i);

    expect(
      isEligibleForOnlinePaymentRetry({
        paymentMethod: 'RAZORPAY',
        orderStatus: 'PENDING_PAYMENT',
        paymentStatus: 'FAILED',
        reservationStatus: 'RESERVED',
        reservationExpiresAt: future,
      })
    ).toBe(true);

    expect(
      isEligibleForOnlinePaymentRetry({
        paymentMethod: 'RAZORPAY',
        orderStatus: 'PENDING_PAYMENT',
        paymentStatus: 'FAILED',
        reservationStatus: 'RESERVED',
        reservationExpiresAt: past,
      })
    ).toBe(false);

    expect(
      shouldStopOrderPolling({
        paymentMethod: 'RAZORPAY',
        orderStatus: 'PENDING_PAYMENT',
        paymentStatus: 'PENDING',
        needsManualReview: false,
      })
    ).toBe(false);
    expect(
      shouldStopOrderPolling({
        paymentMethod: 'RAZORPAY',
        orderStatus: 'CONFIRMED',
        paymentStatus: 'PAID',
      })
    ).toBe(true);
    expect(
      shouldStopOrderPolling({
        paymentMethod: 'RAZORPAY',
        orderStatus: 'EXPIRED',
        paymentStatus: 'VOID',
      })
    ).toBe(true);
    expect(
      shouldStopOrderPolling({
        paymentMethod: 'RAZORPAY',
        orderStatus: 'PENDING_PAYMENT',
        paymentStatus: 'PENDING',
        needsManualReview: true,
      })
    ).toBe(true);
  });

  it('sends guest order token via X-Guest-Token header and never inside the request URL', async () => {
    const origFetch = globalThis.fetch;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => ({ success: true, data: { orderNumber: 'ORD-20261230-0009' } }),
    }));
    globalThis.fetch = fetchMock;
    const secretToken = 'x'.repeat(64);
    try {
      await getGuestOrder('ORD-20261230-0009', secretToken);
    } finally {
      globalThis.fetch = origFetch;
    }

    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(calledUrl).toContain('/orders/guest?orderNumber=ORD-20261230-0009');
    expect(calledUrl).not.toContain(secretToken);
    expect(calledUrl).not.toContain('token=');
    expect(calledInit.headers['X-Guest-Token']).toBe(secretToken);
  });

  it('persists only SHA-256 fingerprint digest + idempotency key in sessionStorage, reuses on match, rotates on change, retires on clear, and fails closed on storage error', async () => {
    const fp1 = buildCheckoutFingerprint({
      isAuthenticated: false,
      paymentMethod: 'PAY_AT_STORE',
      pickupNotes: 'Side door',
      guest: { name: 'Private Name', email: 'private@example.com', phone: '+919876543210' },
      items: [{ variantId: 'a', quantity: 1 }],
    });
    const fp2 = buildCheckoutFingerprint({
      isAuthenticated: false,
      paymentMethod: 'PAY_AT_STORE',
      pickupNotes: 'Front counter',
      guest: { name: 'Private Name', email: 'private@example.com', phone: '+919876543210' },
      items: [{ variantId: 'a', quantity: 1 }],
    });

    const first = await getOrPersistCheckoutIdempotencyKey(fp1);
    expect(first.reused).toBe(false);
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(window.localStorage.length).toBe(0);

    const rawStored = window.sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY);
    expect(rawStored).not.toContain('private@example.com');
    expect(rawStored).not.toContain('Private Name');
    expect(rawStored).not.toContain('+919876543210');
    expect(rawStored).not.toContain('Side door');

    // Identical fingerprint reuses stored key
    const reused = await getOrPersistCheckoutIdempotencyKey(fp1);
    expect(reused.reused).toBe(true);
    expect(reused.key).toBe(first.key);

    // Changed fingerprint rotates key
    const rotated = await getOrPersistCheckoutIdempotencyKey(fp2);
    expect(rotated.reused).toBe(false);
    expect(rotated.key).not.toBe(first.key);

    // Retire clears record only when key matches
    clearCheckoutIdempotencyKey(first.key); // stale key does not clear newer record
    expect(window.sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY)).not.toBeNull();
    clearCheckoutIdempotencyKey(rotated.key);
    expect(window.sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY)).toBeNull();

    // Fails closed if sessionStorage.setItem throws
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('QuotaExceededError');
    });
    await expect(getOrPersistCheckoutIdempotencyKey(fp1)).rejects.toMatchObject({
      code: 'CHECKOUT_STORAGE_UNAVAILABLE',
    });
  });
});
