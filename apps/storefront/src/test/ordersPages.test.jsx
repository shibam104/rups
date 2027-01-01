import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { routeDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as cartService from '../features/cart/cartService.js';
import * as orderService from '../features/orders/orderService.js';
import * as checkoutService from '../features/checkout/checkoutService.js';
import { saveGuestOrderToken } from '../features/checkout/guestOrderStorage.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';

const ORDER_ID_1 = '000000000000000000000101';
const ORDER_ID_2 = '000000000000000000000102';
const GUEST_TOKEN_1 = 'a'.repeat(64);
const GUEST_TOKEN_2 = 'b'.repeat(64);

const CUSTOMER = {
  id: 'cust-99',
  name: 'Kavya Rao',
  email: 'kavya@example.com',
  phone: '+919876543210',
  role: 'customer',
};

function makeOrder(overrides = {}) {
  return {
    id: ORDER_ID_1,
    orderNumber: 'ORD-20261230-00101',
    userId: CUSTOMER.id,
    isGuestOrder: false,
    customerSnapshot: {
      name: 'Kavya Rao',
      email: 'kavya@example.com',
      phone: '+919876543210',
    },
    items: [
      {
        productId: 'p1',
        variantId: 'v1',
        sku: 'LIP-01',
        name: 'Snapshot Lip Tint',
        variantLabel: 'Ruby',
        optionValues: { Shade: 'Ruby' },
        brandName: 'Atelier',
        categoryName: 'Lips',
        imageUrl: null,
        unitPricePaise: 50000,
        quantity: 2,
        lineTotalPaise: 100000,
      },
    ],
    subtotalPaise: 100000,
    taxPaise: 18000,
    taxSnapshot: { mode: 'EXCLUSIVE', label: 'GST', rateBps: 1800, taxablePaise: 100000, taxPaise: 18000 },
    discountPaise: 0,
    totalPaise: 118000,
    paymentMethod: 'PAY_AT_STORE',
    orderStatus: 'CONFIRMED',
    paymentStatus: 'PENDING',
    reservationStatus: 'RESERVED',
    reservationExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    pickupNotes: 'Counter pickup after 6 PM',
    cancelledReason: null,
    needsManualReview: false,
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:00.000Z',
    payments: [],
    ...overrides,
  };
}

function renderAt(path, { autoRestore = false } = {}) {
  const router = createMemoryRouter(routeDefinitions, { initialEntries: [path] });
  return {
    router,
    ...render(
      <FeedbackProvider>
        <CartProvider>
          <AuthProvider autoRestore={autoRestore}>
            <RouterProvider router={router} />
          </AuthProvider>
        </CartProvider>
      </FeedbackProvider>
    ),
  };
}

function mockCustomerSession() {
  vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
    setAccessToken('cust-jwt');
    return { status: 'authenticated', accessToken: 'cust-jwt', user: CUSTOMER, error: null };
  });
  vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({
    data: { items: [], subtotalPaise: 0, itemCount: 0, cartVersion: 0 },
  });
}

describe('Milestone 4F — Order History, Order Detail, Guest Lookup & Cancellation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('redirects unauthenticated visitors and blocks staff/admin sessions from /account/orders', async () => {
    // 1. Unauthenticated redirects to /login
    const guest = renderAt('/account/orders', { autoRestore: false });
    await waitFor(() => expect(guest.router.state.location.pathname).toBe('/login'));
    guest.unmount();

    // 2. Staff session is ignored by AuthContext -> redirected away from /account/orders
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('staff-jwt');
      return {
        status: 'authenticated',
        accessToken: 'staff-jwt',
        user: { ...CUSTOMER, role: 'staff' },
        error: null,
      };
    });
    const listSpy = vi.spyOn(orderService, 'listMyOrders');
    const staff = renderAt('/account/orders', { autoRestore: true });
    await waitFor(() => expect(staff.router.state.location.pathname).toBe('/login'));
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('loads paginated customer order history with empty/error/retry states and status filtering', async () => {
    mockCustomerSession();
    const listSpy = vi
      .spyOn(orderService, 'listMyOrders')
      .mockRejectedValueOnce(new ApiError('Server down', { status: 500, code: 'INTERNAL_ERROR' }))
      .mockResolvedValueOnce({
        data: [makeOrder()],
        pagination: { page: 1, limit: 10, total: 12, totalPages: 2, hasNext: true, hasPrev: false },
      })
      .mockResolvedValueOnce({
        data: [
          makeOrder({
            id: ORDER_ID_2,
            orderNumber: 'ORD-20261229-00099',
            orderStatus: 'COLLECTED',
            paymentStatus: 'PAID',
            reservationStatus: 'COMMITTED',
            totalPaise: 59900,
          }),
        ],
        pagination: { page: 2, limit: 10, total: 12, totalPages: 2, hasNext: false, hasPrev: true },
      })
      .mockResolvedValueOnce({
        data: [],
        pagination: { page: 1, limit: 10, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
      });

    renderAt('/account/orders', { autoRestore: true });

    // Error state + retry
    expect(await screen.findByText(/Unable to load orders/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));

    // Page 1 rendered with INR formatting and pagination
    expect(await screen.findByText('ORD-20261230-00101')).toBeInTheDocument();
    expect(screen.getByText(/1,180\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 2/i)).toBeInTheDocument();

    // Navigate to Page 2
    fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));
    expect(await screen.findByText('ORD-20261229-00099')).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, limit: 10 }),
      expect.anything()
    );

    // Filter to CANCELLED -> empty state
    fireEvent.change(screen.getByLabelText(/filter/i), { target: { value: 'CANCELLED' } });
    expect(await screen.findByText(/No matching orders/i)).toBeInTheDocument();
  });

  it('displays immutable snapshot details, blocks duplicate cancellation clicks, confirms via dialog, refreshes after cancel, and handles ineligible/rejected states safely', async () => {
    mockCustomerSession();
    const initial = makeOrder();
    const cancelled = makeOrder({
      orderStatus: 'CANCELLED',
      paymentStatus: 'VOID',
      reservationStatus: 'RELEASED',
      cancelledReason: 'Changed shade',
    });

    const getSpy = vi
      .spyOn(checkoutService, 'getMyOrder')
      .mockResolvedValueOnce({ data: initial })
      .mockResolvedValueOnce({ data: cancelled });

    let resolveCancel;
    const cancelSpy = vi.spyOn(orderService, 'cancelMyOrder').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCancel = resolve;
        })
    );

    const first = renderAt(`/account/orders/${ORDER_ID_1}`, { autoRestore: true });
    expect(await screen.findByText('Snapshot Lip Tint')).toBeInTheDocument();
    expect(screen.getByText(/SKU: LIP-01/)).toBeInTheDocument();
    expect(screen.getAllByText(/₹1,000\.00/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/₹180\.00/)).toBeInTheDocument();
    expect(screen.getByText(/₹1,180\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Counter pickup after 6 PM/)).toBeInTheDocument();

    // Open confirmation dialog and cancel with duplicate click guard
    fireEvent.click(screen.getByRole('button', { name: /cancel order/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Changed shade' } });

    const confirmBtn = screen.getByRole('button', { name: /confirm cancellation/i });
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledWith(ORDER_ID_1, 'Changed shade');

    await act(async () => {
      resolveCancel({ data: cancelled });
    });
    expect(await screen.findByText(/Order cancelled/i)).toBeInTheDocument();
    expect(screen.queryByText(/refund completed/i)).not.toBeInTheDocument();
    expect(getSpy).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: /cancel order/i })).not.toBeInTheDocument();
    first.unmount();

    // Paid / READY_FOR_PICKUP order hides cancel button and shows refund pending notice accurately
    mockCustomerSession();
    vi.spyOn(checkoutService, 'getMyOrder').mockResolvedValueOnce({
      data: makeOrder({
        orderStatus: 'READY_FOR_PICKUP',
        paymentMethod: 'RAZORPAY',
        paymentStatus: 'REFUND_PENDING',
        reservationStatus: 'COMMITTED',
        payments: [{ refundStatus: 'PROCESSING' }],
      }),
    });
    const second = renderAt(`/account/orders/${ORDER_ID_1}`, { autoRestore: true });
    expect(await screen.findByText(/Refund is pending review\/processing/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel order/i })).not.toBeInTheDocument();
    second.unmount();

    // Backend 409 rejection displays safe message without crashing
    mockCustomerSession();
    vi.spyOn(checkoutService, 'getMyOrder').mockResolvedValue({ data: makeOrder() });
    vi.spyOn(orderService, 'cancelMyOrder').mockRejectedValueOnce(
      new ApiError('Already ready', { status: 409, code: 'CANNOT_CANCEL_READY_ORDER' })
    );
    renderAt(`/account/orders/${ORDER_ID_1}`, { autoRestore: true });
    fireEvent.click(await screen.findByRole('button', { name: /cancel order/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm cancellation/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot be cancelled online/i);
  });

  it('supports multiple guest orders via X-Guest-Token header, handles missing/invalid tokens, and cancels with body token without URL/localStorage leakage', async () => {
    saveGuestOrderToken('ORD-GUEST-001', GUEST_TOKEN_1);
    saveGuestOrderToken('ORD-GUEST-002', GUEST_TOKEN_2);
    expect(window.localStorage.length).toBe(0);

    const guestOrder1 = makeOrder({
      id: '000000000000000000000201',
      orderNumber: 'ORD-GUEST-001',
      isGuestOrder: true,
    });
    const guestCancelled = makeOrder({
      id: '000000000000000000000201',
      orderNumber: 'ORD-GUEST-001',
      isGuestOrder: true,
      orderStatus: 'CANCELLED',
      paymentStatus: 'VOID',
      reservationStatus: 'RELEASED',
    });

    const origFetch = globalThis.fetch;
    const fetchMock = vi.fn(async (url, init) => {
      if (url.includes('/orders/guest/cancel')) {
        expect(init.method).toBe('POST');
        expect(url).not.toContain(GUEST_TOKEN_1);
        expect(JSON.parse(init.body)).toEqual({
          orderNumber: 'ORD-GUEST-001',
          token: GUEST_TOKEN_1,
        });
        return {
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
          json: async () => ({ success: true, data: guestCancelled }),
        };
      }
      expect(url).toContain('/orders/guest?orderNumber=');
      expect(url).not.toContain('token=');
      expect(url).not.toContain(GUEST_TOKEN_1);
      expect(url).not.toContain(GUEST_TOKEN_2);
      if (init.headers['X-Guest-Token'] === GUEST_TOKEN_2) {
        return {
          ok: false,
          status: 404,
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
          json: async () => ({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Order not found' },
          }),
        };
      }
      expect(init.headers['X-Guest-Token']).toBe(GUEST_TOKEN_1);
      const returnOrder = fetchMock.mock.calls.some(([u]) => u.includes('/cancel'))
        ? guestCancelled
        : guestOrder1;
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({ success: true, data: returnOrder }),
      };
    });
    globalThis.fetch = fetchMock;

    try {
      const { router } = renderAt('/orders/lookup', { autoRestore: false });
      expect(screen.getByText('ORD-GUEST-001')).toBeInTheDocument();
      expect(screen.getByText('ORD-GUEST-002')).toBeInTheDocument();
      expect(router.state.location.search).toBe('');

      // Missing token shows recovery message without calling backend
      fireEvent.change(screen.getByLabelText(/order number/i), {
        target: { value: 'ORD-NO-TOKEN' },
      });
      fireEvent.click(screen.getByRole('button', { name: /look up order/i }));
      expect(await screen.findByText(/Access token unavailable in this tab/i)).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();

      // Invalid token handled safely
      const viewButtons = screen.getAllByRole('button', { name: /view order/i });
      // List is newest-first: ORD-GUEST-002 is first or second depending on timestamp; target by typing
      fireEvent.change(screen.getByLabelText(/order number/i), {
        target: { value: 'ORD-GUEST-002' },
      });
      fireEvent.click(screen.getByRole('button', { name: /look up order/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/could not verify access/i);
      expect(viewButtons.length).toBe(2);

      // Valid guest order loads via X-Guest-Token header and cancels via request body token
      fireEvent.change(screen.getByLabelText(/order number/i), {
        target: { value: 'ORD-GUEST-001' },
      });
      fireEvent.click(screen.getByRole('button', { name: /look up order/i }));
      expect(await screen.findByText('Snapshot Lip Tint')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /cancel order/i }));
      fireEvent.click(screen.getByRole('button', { name: /confirm cancellation/i }));
      expect(await screen.findByText(/Order cancelled/i)).toBeInTheDocument();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('aborts and invalidates pending guest lookup when submitting an order without a token or with an invalid short number', async () => {
    saveGuestOrderToken('ORD-SLOW-001', GUEST_TOKEN_1);

    let resolveSlow1;
    let resolveSlow2;
    let abortedSignal1 = false;
    let abortedSignal2 = false;

    const getGuestSpy = vi
      .spyOn(orderService, 'getGuestOrder')
      .mockImplementationOnce((_orderNumber, _token, signal) => {
        signal?.addEventListener('abort', () => {
          abortedSignal1 = true;
        });
        return new Promise((resolve) => {
          resolveSlow1 = resolve;
        });
      })
      .mockImplementationOnce((_orderNumber, _token, signal) => {
        signal?.addEventListener('abort', () => {
          abortedSignal2 = true;
        });
        return new Promise((resolve) => {
          resolveSlow2 = resolve;
        });
      });

    renderAt('/orders/lookup', { autoRestore: false });

    // 1. Start slow valid lookup, then submit order number without saved token
    fireEvent.click(screen.getByRole('button', { name: /view order/i }));
    expect((await screen.findAllByText(/Retrieving guest order/i)).length).toBeGreaterThanOrEqual(1);
    expect(getGuestSpy).toHaveBeenCalledTimes(1);

    const input = screen.getByLabelText(/order number/i);
    fireEvent.change(input, { target: { value: 'ORD-MISSING-999' } });
    fireEvent.submit(input.closest('form'));

    expect(abortedSignal1).toBe(true);
    expect(screen.queryByText(/Retrieving guest order/i)).not.toBeInTheDocument();
    expect(await screen.findByText(/Access token unavailable in this tab/i)).toBeInTheDocument();

    // Even if the earlier lookup resolves afterward (ignoring abort), it MUST NOT overwrite state
    await act(async () => {
      resolveSlow1({
        data: makeOrder({
          orderNumber: 'ORD-SLOW-001',
          isGuestOrder: true,
          items: [
            {
              ...makeOrder().items[0],
              name: 'Stale Slow Product',
            },
          ],
        }),
      });
    });
    expect(screen.queryByText('Stale Slow Product')).not.toBeInTheDocument();
    expect(screen.getByText(/Access token unavailable in this tab/i)).toBeInTheDocument();

    // 2. Start another slow valid lookup, then submit an invalid short order number
    fireEvent.click(screen.getByRole('button', { name: /view order/i }));
    expect((await screen.findAllByText(/Retrieving guest order/i)).length).toBeGreaterThanOrEqual(1);
    expect(getGuestSpy).toHaveBeenCalledTimes(2);

    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.submit(input.closest('form'));

    expect(abortedSignal2).toBe(true);
    expect(screen.queryByText(/Retrieving guest order/i)).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(/enter a valid order number/i);

    await act(async () => {
      resolveSlow2({
        data: makeOrder({
          orderNumber: 'ORD-SLOW-001',
          isGuestOrder: true,
          items: [
            {
              ...makeOrder().items[0],
              name: 'Second Stale Product',
            },
          ],
        }),
      });
    });
    expect(screen.queryByText('Second Stale Product')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/enter a valid order number/i);
  });
});
