import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { OrderConfirmationPage } from '../pages/OrderConfirmationPage.jsx';
import * as authService from '../features/auth/authService.js';
import * as cartService from '../features/cart/cartService.js';
import * as checkoutService from '../features/checkout/checkoutService.js';
import { saveGuestOrderToken } from '../features/checkout/guestOrderStorage.js';
import { setAccessToken } from '../lib/tokenStore.js';

const ORDER_ID = '000000000000000000000088';
const GUEST_TOKEN = 't'.repeat(64);
const CUSTOMER = {
  id: 'cust-1',
  name: 'Asha Verma',
  email: 'asha@example.com',
  phone: '+919876543210',
  role: 'customer',
};

function makeOrder(overrides = {}) {
  return {
    id: ORDER_ID,
    orderNumber: 'ORD-20261230-0088',
    isGuestOrder: true,
    customerSnapshot: { name: 'Asha Verma', email: 'asha@example.com', phone: '+919876543210' },
    items: [
      {
        productId: 'p1',
        variantId: '000000000000000000000001',
        name: 'Serum',
        variantLabel: '30ml',
        unitPricePaise: 99900,
        quantity: 1,
        lineTotalPaise: 99900,
      },
    ],
    subtotalPaise: 99900,
    taxPaise: 0,
    taxSnapshot: { mode: 'NONE', label: 'Tax', rateBps: 0, taxablePaise: 0, taxPaise: 0 },
    discountPaise: 0,
    totalPaise: 99900,
    paymentMethod: 'RAZORPAY',
    orderStatus: 'PENDING_PAYMENT',
    paymentStatus: 'PENDING',
    reservationStatus: 'RESERVED',
    reservationExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    needsManualReview: false,
    ...overrides,
  };
}

function renderOrderPage(entry, { autoRestore = false, pollIntervalMs = 20, maxPollAttempts = 3 } = {}) {
  const router = createMemoryRouter(
    [
      {
        path: '/orders/:orderRef',
        element: (
          <OrderConfirmationPage
            pollIntervalMs={pollIntervalMs}
            maxPollAttempts={maxPollAttempts}
          />
        ),
      },
    ],
    { initialEntries: [entry] }
  );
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

describe('OrderConfirmationPage — access, webhook polling & cleanup (Milestone 4E)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses guest lookup when token is missing in sessionStorage', async () => {
    const guestSpy = vi.spyOn(checkoutService, 'getGuestOrder');
    renderOrderPage('/orders/ORD-20261230-0088');

    expect(await screen.findByText(/Order access unavailable in this tab/i)).toBeInTheDocument();
    expect(guestSpy).not.toHaveBeenCalled();
  });

  it('polls guest order while awaitingWebhook, ignores temporary polling failures, and stops once webhook marks PAID', async () => {
    saveGuestOrderToken('ORD-20261230-0088', GUEST_TOKEN);
    const pendingOrder = makeOrder();
    const paidOrder = makeOrder({
      orderStatus: 'CONFIRMED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
    });

    const guestSpy = vi
      .spyOn(checkoutService, 'getGuestOrder')
      .mockResolvedValueOnce({ data: pendingOrder }) // initial fetch
      .mockRejectedValueOnce(new Error('Transient network error')) // poll 1 fails safely
      .mockResolvedValueOnce({ data: paidOrder }); // poll 2 confirms PAID

    renderOrderPage({
      pathname: '/orders/ORD-20261230-0088',
      state: { order: pendingOrder, verificationReceived: true, awaitingWebhook: true },
    });

    expect(
      screen.getByText(/Payment verification received — confirmation pending/i)
    ).toBeInTheDocument();

    // After poll 2 succeeds, shows confirmed PAID status and stops polling
    expect(await screen.findByText(/Online payment confirmed/i)).toBeInTheDocument();
    const callsAfterPaid = guestSpy.mock.calls.length;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(guestSpy).toHaveBeenCalledTimes(callsAfterPaid);
  });

  it('stops polling at maxPollAttempts with honest delayed-confirmation notice and cleans up on unmount', async () => {
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('jwt-ok');
      return { status: 'authenticated', accessToken: 'jwt-ok', user: CUSTOMER, error: null };
    });
    vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({
      data: { items: [], subtotalPaise: 0, itemCount: 0, cartVersion: 0 },
    });

    const pendingOrder = makeOrder({ isGuestOrder: false });
    const myOrderSpy = vi
      .spyOn(checkoutService, 'getMyOrder')
      .mockResolvedValue({ data: pendingOrder });

    renderOrderPage(
      {
        pathname: `/orders/${ORDER_ID}`,
        state: { order: pendingOrder, verificationReceived: true, awaitingWebhook: true },
      },
      { autoRestore: true, pollIntervalMs: 15, maxPollAttempts: 2 }
    );

    expect(
      await screen.findByText(/Confirmation is taking longer than expected/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Online payment confirmed/i)).not.toBeInTheDocument();
    const callsAtStop = myOrderSpy.mock.calls.length;
    expect(callsAtStop).toBeLessThanOrEqual(3); // initial fetch + 2 bounded polls

    // Unmount cleanup prevents further calls
    const secondSpy = myOrderSpy.mockClear();
    const second = renderOrderPage(
      {
        pathname: `/orders/${ORDER_ID}`,
        state: { order: pendingOrder, verificationReceived: true, awaitingWebhook: true },
      },
      { autoRestore: false, pollIntervalMs: 50, maxPollAttempts: 5 }
    );
    second.unmount();
    await waitFor(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(secondSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
