import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { routeDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as cartService from '../features/cart/cartService.js';
import * as checkoutService from '../features/checkout/checkoutService.js';
import * as razorpaySdk from '../features/checkout/razorpaySdk.js';
import { loadGuestCart, saveGuestCart } from '../features/cart/guestCartStorage.js';
import { getGuestOrderToken } from '../features/checkout/guestOrderStorage.js';
import { CHECKOUT_IDEMPOTENCY_STORAGE_KEY } from '../features/checkout/checkoutIdempotencyStorage.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';

const V1 = '000000000000000000000001';
const GUEST_TOKEN = 'g'.repeat(64);
const CUSTOMER = {
  id: 'cust-1',
  name: 'Asha Verma',
  email: 'asha@example.com',
  phone: '+919876543210',
  role: 'customer',
};

function makeHydratedCart() {
  return {
    items: [
      {
        productId: 'p1',
        variantId: V1,
        sku: 'LP-01',
        name: 'Velvet Matte Lipstick',
        slug: 'velvet-matte-lipstick',
        variantLabel: 'Rosewood',
        optionValues: { Shade: 'Rosewood' },
        imageUrl: null,
        unitPricePaise: 59900,
        quantity: 2,
        lineTotalPaise: 119800,
        availableQuantity: 5,
        isAvailable: true,
        inStock: true,
      },
    ],
    subtotalPaise: 119800,
    itemCount: 2,
    cartVersion: 1,
  };
}

function makeOrder(overrides = {}) {
  return {
    id: '000000000000000000000099',
    orderNumber: 'ORD-20261230-0001',
    isGuestOrder: true,
    customerSnapshot: {
      name: 'Asha Verma',
      email: 'asha@example.com',
      phone: '+919876543210',
    },
    items: [
      {
        productId: 'p1',
        variantId: V1,
        sku: 'LP-01',
        name: 'Velvet Matte Lipstick',
        variantLabel: 'Rosewood',
        unitPricePaise: 59900,
        quantity: 2,
        lineTotalPaise: 119800,
      },
    ],
    subtotalPaise: 119800,
    taxPaise: 0,
    taxSnapshot: { mode: 'NONE', label: 'Tax', rateBps: 0, taxablePaise: 0, taxPaise: 0 },
    discountPaise: 0,
    totalPaise: 119800,
    paymentMethod: 'PAY_AT_STORE',
    orderStatus: 'CONFIRMED',
    paymentStatus: 'PENDING',
    reservationStatus: 'RESERVED',
    reservationExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    pickupNotes: null,
    needsManualReview: false,
    ...overrides,
  };
}

function renderAt(path, { autoRestore = false, cartInitialMode = 'guest' } = {}) {
  const router = createMemoryRouter(routeDefinitions, { initialEntries: [path] });
  return {
    router,
    ...render(
      <FeedbackProvider>
        <CartProvider initialMode={cartInitialMode}>
          <AuthProvider autoRestore={autoRestore}>
            <RouterProvider router={router} />
          </AuthProvider>
        </CartProvider>
      </FeedbackProvider>
    ),
  };
}

describe('CheckoutPage — sign-in required, authenticated, idempotency, Pay at Store & Razorpay (Milestone 4E)', () => {
  afterEach(() => {
    setAccessToken(null);
    vi.restoreAllMocks();
  });

  function mockAuthenticatedCustomer() {
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('auth-jwt');
      return { status: 'authenticated', accessToken: 'auth-jwt', user: CUSTOMER, error: null };
    });
    return vi
      .spyOn(cartService, 'fetchServerCart')
      .mockResolvedValue({ data: makeHydratedCart() });
  }

  it('redirects unauthenticated /checkout to /login', async () => {
    const { router } = renderAt('/checkout');
    expect(await screen.findByRole('heading', { level: 1, name: /sign in/i })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('creates authenticated PAY_AT_STORE pickup order without Razorpay and clears idempotency storage', async () => {
    mockAuthenticatedCustomer();
    const rzpSpy = vi.spyOn(razorpaySdk, 'openRazorpayCheckout');
    const authOrder = makeOrder({ isGuestOrder: false });
    const orderSpy = vi.spyOn(checkoutService, 'createOrder').mockResolvedValueOnce({
      data: { order: authOrder },
    });
    vi.spyOn(checkoutService, 'getMyOrder').mockResolvedValue({ data: authOrder });

    const { router } = renderAt('/checkout', { autoRestore: true });
    expect(await screen.findByRole('heading', { level: 1, name: /pickup checkout/i })).toBeInTheDocument();
    expect(await screen.findByText('asha@example.com')).toBeInTheDocument();

    // Pickup-only UI: no shipping address input, delivery options, or tender selector
    expect(screen.queryByLabelText(/shipping address/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/delivery/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/\b(upi|cash|card)\b/i)).not.toBeInTheDocument();

    // Checkout summary labels subtotal accurately and never presents it as estimated/final total
    expect(screen.getByText(/Items subtotal \(2\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Tax & final payable total/i)).toBeInTheDocument();
    expect(screen.queryByText(/Estimated total/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/pickup notes/i), { target: { value: 'Evening pickup' } });
    fireEvent.click(screen.getByRole('button', { name: /place pickup order/i }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/orders/${authOrder.id}`)
    );
    expect(window.sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY)).toBeNull();
    expect(rzpSpy).not.toHaveBeenCalled();

    expect(orderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        isAuthenticated: true,
        paymentMethod: 'PAY_AT_STORE',
        pickupNotes: 'Evening pickup',
        idempotencyKey: expect.any(String),
      })
    );
    expect(orderSpy.mock.calls[0][0].items).toBeUndefined();
    expect(await screen.findByText(/Order confirmed — Pay at Store/i)).toBeInTheDocument();
  });

  it('reuses idempotency key on identical retry, rotates key after payload change, and blocks duplicate clicks', async () => {
    mockAuthenticatedCustomer();

    let rejectFirst;
    const authPending = makeOrder({
      isGuestOrder: false,
      paymentMethod: 'RAZORPAY',
      orderStatus: 'PENDING_PAYMENT',
    });
    const orderSpy = vi
      .spyOn(checkoutService, 'createOrder')
      .mockImplementationOnce(
        () =>
          new Promise((_res, rej) => {
            rejectFirst = rej;
          })
      )
      .mockRejectedValueOnce(new ApiError('Network down', { code: 'NETWORK_ERROR', isNetworkError: true }))
      .mockResolvedValueOnce({ data: { order: authPending } });
    vi.spyOn(checkoutService, 'createRazorpayPaymentOrder').mockRejectedValueOnce(
      new ApiError('Ambiguous', { status: 503, code: 'PAYMENT_INITIATION_AMBIGUOUS' })
    );
    vi.spyOn(checkoutService, 'getMyOrder').mockResolvedValue({
      data: { ...authPending, needsManualReview: true },
    });

    const { router } = renderAt('/checkout', { autoRestore: true });
    await screen.findByRole('heading', { level: 1, name: /pickup checkout/i });
    await screen.findByText('asha@example.com');

    const submitBtn = screen.getByRole('button', { name: /place pickup order/i });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn); // duplicate click blocked synchronously
    await waitFor(() => expect(orderSpy).toHaveBeenCalledTimes(1));
    const firstKey = orderSpy.mock.calls[0][0].idempotencyKey;

    await act(async () => {
      rejectFirst(new ApiError('Network timeout', { code: 'NETWORK_ERROR', isNetworkError: true }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/network error/i);

    // Identical retry reuses EXACT same Idempotency-Key
    fireEvent.click(screen.getByRole('button', { name: /place pickup order/i }));
    await waitFor(() => expect(orderSpy).toHaveBeenCalledTimes(2));
    expect(orderSpy.mock.calls[1][0].idempotencyKey).toBe(firstKey);

    // Changing paymentMethod rotates Idempotency-Key
    fireEvent.click(screen.getByRole('radio', { name: /pay online \(razorpay\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /place order & pay online/i }));
    await waitFor(() => expect(orderSpy).toHaveBeenCalledTimes(3));
    expect(orderSpy.mock.calls[2][0].idempotencyKey).not.toBe(firstKey);

    // Ambiguous initiation navigates to confirmation page and does NOT auto-retry
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/orders/${authPending.id}`)
    );
    expect(screen.queryByRole('button', { name: /complete online payment/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry online payment/i })).not.toBeInTheDocument();
  });

  it('omits items on authenticated checkout, verifies Razorpay callback with guest/auth token, and never displays Paid on awaitingWebhook', async () => {
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('auth-jwt');
      return { status: 'authenticated', accessToken: 'auth-jwt', user: CUSTOMER, error: null };
    });
    const fetchCartSpy = vi
      .spyOn(cartService, 'fetchServerCart')
      .mockResolvedValue({ data: makeHydratedCart() });
    const onlineOrder = makeOrder({
      isGuestOrder: false,
      paymentMethod: 'RAZORPAY',
      orderStatus: 'PENDING_PAYMENT',
      paymentStatus: 'PENDING',
    });
    const orderSpy = vi.spyOn(checkoutService, 'createOrder').mockResolvedValueOnce({
      data: { order: onlineOrder },
    });
    const createRzpSpy = vi
      .spyOn(checkoutService, 'createRazorpayPaymentOrder')
      .mockResolvedValueOnce({
        data: {
          orderId: onlineOrder.id,
          orderNumber: onlineOrder.orderNumber,
          razorpayOrderId: 'order_rzp_123',
          amountPaise: 119800,
          currency: 'INR',
          keyId: 'rzp_test_public',
          reused: false,
        },
      });
    const openSpy = vi.spyOn(razorpaySdk, 'openRazorpayCheckout').mockImplementationOnce(async (opts) => {
      expect(opts.amountPaise).toBe(119800);
      expect(opts.currency).toBe('INR');
      expect(opts.keyId).toBe('rzp_test_public');
      expect(opts.razorpayOrderId).toBe('order_rzp_123');
      await opts.onSuccess({
        razorpay_order_id: 'order_rzp_123',
        razorpay_payment_id: 'pay_rzp_456',
        razorpay_signature: 'a'.repeat(64),
      });
      return {};
    });
    const verifySpy = vi.spyOn(checkoutService, 'verifyRazorpayPayment').mockResolvedValueOnce({
      data: {
        verified: true,
        awaitingWebhook: true,
        orderId: onlineOrder.id,
        orderNumber: onlineOrder.orderNumber,
        orderStatus: 'PENDING_PAYMENT',
        paymentStatus: 'PENDING',
        reservationStatus: 'RESERVED',
        needsManualReview: false,
      },
    });
    vi.spyOn(checkoutService, 'getMyOrder').mockResolvedValue({ data: onlineOrder });

    const { router } = renderAt('/checkout', { autoRestore: true });
    expect(await screen.findByText('asha@example.com')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /pay online \(razorpay\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /place order & pay online/i }));

    await waitFor(() => expect(orderSpy).toHaveBeenCalledTimes(1));
    expect(orderSpy.mock.calls[0][0].isAuthenticated).toBe(true);
    expect(orderSpy.mock.calls[0][0].items).toBeUndefined(); // backend reads server cart
    expect(fetchCartSpy.mock.calls.length).toBeGreaterThanOrEqual(2); // refreshed after order
    expect(createRzpSpy).toHaveBeenCalledWith(
      expect.objectContaining({ isAuthenticated: true, orderId: onlineOrder.id })
    );
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(verifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        isAuthenticated: true,
        orderId: onlineOrder.id,
        razorpayOrderId: 'order_rzp_123',
        razorpayPaymentId: 'pay_rzp_456',
      })
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/orders/${onlineOrder.id}`)
    );
    expect(
      await screen.findByText(/Payment verification received — confirmation pending/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Online payment confirmed/i)).not.toBeInTheDocument();
  });

  it('handles Razorpay modal dismissal without marking paid or failed and keeps guest verify token in body', async () => {
    mockAuthenticatedCustomer();
    const pendingOrder = makeOrder({
      isGuestOrder: false,
      paymentMethod: 'RAZORPAY',
      orderStatus: 'PENDING_PAYMENT',
    });
    vi.spyOn(checkoutService, 'createOrder').mockResolvedValueOnce({
      data: { order: pendingOrder },
    });
    const rzpCreateSpy = vi.spyOn(checkoutService, 'createRazorpayPaymentOrder').mockResolvedValueOnce({
      data: {
        orderId: pendingOrder.id,
        orderNumber: pendingOrder.orderNumber,
        razorpayOrderId: 'order_rzp_auth',
        amountPaise: 119800,
        currency: 'INR',
        keyId: 'rzp_test_auth',
        reused: false,
      },
    });
    vi.spyOn(razorpaySdk, 'openRazorpayCheckout').mockImplementationOnce(async (opts) => {
      opts.onDismiss();
      return {};
    });
    vi.spyOn(checkoutService, 'getMyOrder').mockResolvedValue({ data: pendingOrder });

    const { router } = renderAt('/checkout', { autoRestore: true });
    await screen.findByRole('heading', { level: 1, name: /pickup checkout/i });
    await screen.findByText('asha@example.com');
    fireEvent.click(screen.getByRole('radio', { name: /pay online \(razorpay\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /place order & pay online/i }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/orders/${pendingOrder.id}`)
    );
    expect(rzpCreateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        isAuthenticated: true,
        orderId: pendingOrder.id,
      })
    );
    expect(
      await screen.findByText(/Payment checkout was closed before completion/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /complete online payment/i })).toBeInTheDocument();

    // Verify guest verifyRazorpayPayment puts token in JSON body (never X-Guest-Token header)
    const origFetch = globalThis.fetch;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => ({ success: true, data: { verified: true, awaitingWebhook: true } }),
    }));
    globalThis.fetch = fetchMock;
    try {
      await checkoutService.verifyRazorpayPayment({
        isAuthenticated: false,
        orderNumber: 'ORD-20261230-0001',
        token: GUEST_TOKEN,
        razorpayOrderId: 'order_rzp_guest',
        razorpayPaymentId: 'pay_rzp_guest',
        razorpaySignature: 'b'.repeat(64),
      });
    } finally {
      globalThis.fetch = origFetch;
    }
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(calledUrl).toContain('/payments/razorpay/verify');
    expect(calledInit.headers['X-Guest-Token']).toBeUndefined();
    expect(JSON.parse(calledInit.body)).toEqual({
      orderNumber: 'ORD-20261230-0001',
      token: GUEST_TOKEN,
      razorpayOrderId: 'order_rzp_guest',
      razorpayPaymentId: 'pay_rzp_guest',
      razorpaySignature: 'b'.repeat(64),
    });
  });

  it('reuses persisted idempotency key across remount/reload, retires it after recovery, and refuses unsafe submit when sessionStorage fails', async () => {
    const authOrder = makeOrder({ isGuestOrder: false });
    mockAuthenticatedCustomer();
    const orderSpy = vi
      .spyOn(checkoutService, 'createOrder')
      .mockRejectedValueOnce(new ApiError('Timeout', { code: 'NETWORK_ERROR', isNetworkError: true }))
      .mockResolvedValueOnce({
        data: {
          order: authOrder,
          idempotentReplay: true,
        },
      });
    vi.spyOn(checkoutService, 'getMyOrder').mockResolvedValue({ data: authOrder });

    const firstMount = renderAt('/checkout', { autoRestore: true });
    await screen.findByRole('heading', { level: 1, name: /pickup checkout/i });
    await screen.findByText('asha@example.com');
    fireEvent.click(screen.getByRole('button', { name: /place pickup order/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/network error/i);
    const keyBeforeReload = orderSpy.mock.calls[0][0].idempotencyKey;
    expect(window.sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY)).toContain(keyBeforeReload);
    expect(window.sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY)).not.toContain('asha@example.com');
    firstMount.unmount();

    // Simulate reload / remount and retry identical payload -> reuses EXACT same key, then retires it
    mockAuthenticatedCustomer();
    const secondMount = renderAt('/checkout', { autoRestore: true });
    await screen.findByRole('heading', { level: 1, name: /pickup checkout/i });
    await screen.findByText('asha@example.com');
    fireEvent.click(screen.getByRole('button', { name: /place pickup order/i }));

    await waitFor(() =>
      expect(secondMount.router.state.location.pathname).toBe(`/orders/${authOrder.id}`)
    );
    expect(orderSpy.mock.calls[1][0].idempotencyKey).toBe(keyBeforeReload);
    expect(window.sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY)).toBeNull();
    secondMount.unmount();

    // Storage failure prevents submitting an order without reload-safe idempotency
    mockAuthenticatedCustomer();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage blocked');
    });
    const callsBeforeBlocked = orderSpy.mock.calls.length;
    renderAt('/checkout', { autoRestore: true });
    await screen.findByRole('heading', { level: 1, name: /pickup checkout/i });
    await screen.findByText('asha@example.com');
    fireEvent.click(screen.getByRole('button', { name: /place pickup order/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/enable session storage/i);
    expect(orderSpy).toHaveBeenCalledTimes(callsBeforeBlocked);
  });
});
