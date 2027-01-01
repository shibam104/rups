import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { adminRouteDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as ordersService from '../features/orders/ordersService.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';
import {
  REFUND_STATUS_META,
  canAdminCancelOrder,
  canAdminMarkNoShow,
  getAllowedFulfillmentTransitions,
  getCollectionEligibility,
  getStatusMeta,
} from '../features/orders/orderConstants.js';

const ADMIN_USER = {
  id: 'admin-1',
  name: 'Priya Admin',
  email: 'admin@shop.test',
  role: 'admin',
  isActive: true,
};
const STAFF_USER = {
  id: 'staff-1',
  name: 'Riya Staff',
  email: 'staff@shop.test',
  role: 'staff',
  isActive: true,
};

function makeOrder(overrides = {}) {
  return {
    id: 'ord-1',
    orderNumber: 'ORD-20261230-00042',
    userId: null,
    isGuestOrder: true,
    customerSnapshot: {
      name: 'Aanya Verma',
      email: 'aanya@example.com',
      phone: '9876543210',
    },
    items: [
      {
        productId: 'p1',
        variantId: 'v1',
        sku: 'LPK-RUBY-01',
        name: 'Velvet Matte Lipstick',
        variantLabel: 'Ruby Red',
        optionValues: { Shade: 'Ruby' },
        brandName: 'Aura',
        categoryName: 'Lips',
        imageUrl: null,
        unitPricePaise: 59900,
        quantity: 2,
        lineTotalPaise: 119800,
      },
    ],
    subtotalPaise: 119800,
    taxPaise: 0,
    taxSnapshot: { mode: 'NONE', label: 'Tax', rateBps: 0, taxablePaise: 119800, taxPaise: 0 },
    discountPaise: 0,
    totalPaise: 119800,
    paymentMethod: 'PAY_AT_STORE',
    orderStatus: 'CONFIRMED',
    paymentStatus: 'PENDING',
    reservationStatus: 'RESERVED',
    reservationExpiresAt: '2026-12-31T10:00:00.000Z',
    pickupNotes: 'Collecting after 5 PM',
    cancelledReason: null,
    cancelledBy: null,
    readyForPickupAt: null,
    collectedAt: null,
    completedBy: null,
    needsManualReview: false,
    createdAt: '2026-12-30T09:00:00.000Z',
    updatedAt: '2026-12-30T09:00:00.000Z',
    payments: [
      {
        id: 'pay-1',
        provider: 'STORE',
        method: 'PENDING_STORE',
        amountPaise: 119800,
        currency: 'INR',
        status: 'PENDING',
        refundStatus: 'NONE',
        capturedAt: null,
        recordedBy: null,
        createdAt: '2026-12-30T09:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

function renderAt(path, user) {
  vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(async () => {
    setAccessToken('jwt-token');
    return { status: 'authenticated', accessToken: 'jwt-token', user, error: null };
  });
  vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValueOnce({ data: user });

  const router = createMemoryRouter(adminRouteDefinitions, { initialEntries: [path] });
  return render(
    <AdminAuthProvider autoRestore>
      <RouterProvider router={router} />
    </AdminAuthProvider>
  );
}

describe('Admin Orders & Store Pickup Operations (Phase 5E)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces exact lifecycle transition, collection, cancel, and no-show eligibility helpers', () => {
    expect(getAllowedFulfillmentTransitions({ orderStatus: 'CONFIRMED' })).toEqual([
      'PACKING',
      'READY_FOR_PICKUP',
    ]);
    expect(getAllowedFulfillmentTransitions({ orderStatus: 'PACKING' })).toEqual([
      'READY_FOR_PICKUP',
    ]);
    expect(getAllowedFulfillmentTransitions({ orderStatus: 'PENDING_PAYMENT' })).toEqual([]);
    expect(getAllowedFulfillmentTransitions({ orderStatus: 'READY_FOR_PICKUP' })).toEqual([]);
    expect(getAllowedFulfillmentTransitions({ orderStatus: 'COLLECTED' })).toEqual([]);

    expect(
      getCollectionEligibility({
        orderStatus: 'READY_FOR_PICKUP',
        paymentMethod: 'PAY_AT_STORE',
        paymentStatus: 'PENDING',
      })
    ).toEqual({ eligible: true, needsTender: true });
    expect(
      getCollectionEligibility({
        orderStatus: 'READY_FOR_PICKUP',
        paymentMethod: 'RAZORPAY',
        paymentStatus: 'PAID',
      })
    ).toEqual({ eligible: true, needsTender: false });

    // All other payment states or missing/unknown methods are NOT eligible for collection controls
    for (const status of ['FAILED', 'VOID', 'REFUND_PENDING', 'REFUNDED', 'PAID']) {
      expect(
        getCollectionEligibility({
          orderStatus: 'READY_FOR_PICKUP',
          paymentMethod: 'PAY_AT_STORE',
          paymentStatus: status,
        })
      ).toEqual({ eligible: false, needsTender: false });
    }
    for (const status of ['PENDING', 'FAILED', 'VOID', 'REFUND_PENDING', 'REFUNDED']) {
      expect(
        getCollectionEligibility({
          orderStatus: 'READY_FOR_PICKUP',
          paymentMethod: 'RAZORPAY',
          paymentStatus: status,
        })
      ).toEqual({ eligible: false, needsTender: false });
    }
    for (const method of [undefined, null, '', 'WALLET', 'UNKNOWN']) {
      for (const status of ['PENDING', 'PAID', 'FAILED', 'VOID', 'REFUND_PENDING', 'REFUNDED']) {
        expect(
          getCollectionEligibility({
            orderStatus: 'READY_FOR_PICKUP',
            paymentMethod: method,
            paymentStatus: status,
          })
        ).toEqual({ eligible: false, needsTender: false });
      }
    }

    expect(canAdminCancelOrder({ orderStatus: 'COLLECTED' }, true)).toBe(false);
    expect(canAdminCancelOrder({ orderStatus: 'CONFIRMED' }, false)).toBe(false);
    expect(canAdminCancelOrder({ orderStatus: 'CONFIRMED' }, true)).toBe(true);

    expect(
      canAdminMarkNoShow(
        { orderStatus: 'READY_FOR_PICKUP', paymentStatus: 'PENDING', reservationStatus: 'RESERVED' },
        true
      )
    ).toBe(true);
    expect(
      canAdminMarkNoShow(
        { orderStatus: 'READY_FOR_PICKUP', paymentStatus: 'PAID', reservationStatus: 'COMMITTED' },
        true
      )
    ).toBe(false);
    expect(
      canAdminMarkNoShow(
        { orderStatus: 'READY_FOR_PICKUP', paymentStatus: 'PENDING', reservationStatus: 'RESERVED' },
        false
      )
    ).toBe(false);

    expect(getStatusMeta(REFUND_STATUS_META, 'FUTURE_UNKNOWN_STATE').label).toBe(
      'FUTURE_UNKNOWN_STATE'
    );
  });

  it('lists orders with filters, pagination, INR totals, manual review badges, and stale-response protection', async () => {
    let resolveStale;
    const listSpy = vi
      .spyOn(ordersService, 'listAdminOrders')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          })
      )
      .mockResolvedValue({
        data: [makeOrder({ needsManualReview: true })],
        pagination: { page: 1, limit: 20, total: 25, totalPages: 2, hasNext: true, hasPrev: false },
      });

    renderAt('/orders', STAFF_USER);
    const statusSelect = await screen.findByLabelText(/order status/i);
    fireEvent.change(statusSelect, { target: { value: 'CONFIRMED' } });

    expect(await screen.findByText('ORD-20261230-00042')).toBeInTheDocument();
    await act(async () => {
      resolveStale({
        data: [makeOrder({ id: 'stale', orderNumber: 'ORD-STALE-00001' })],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      });
    });

    expect(screen.queryByText('ORD-STALE-00001')).not.toBeInTheDocument();
    expect(screen.getByText('₹1,198.00')).toBeInTheDocument();
    expect(screen.getByText('Review')).toBeInTheDocument();
    expect(screen.getByText(/page 1 of 2/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ orderStatus: 'CONFIRMED', page: 2 }),
        expect.anything()
      )
    );
  });

  it('supports fulfillment workflow for STAFF, hides Admin-only Cancel/No-Show, and handles conflicts safely', async () => {
    const orderConfirmed = makeOrder();
    const orderPacking = makeOrder({ orderStatus: 'PACKING' });
    vi.spyOn(ordersService, 'getAdminOrderById')
      .mockResolvedValueOnce({ data: orderConfirmed })
      .mockResolvedValueOnce({ data: orderPacking });
    const advanceSpy = vi
      .spyOn(ordersService, 'advanceOrderStatus')
      .mockRejectedValueOnce(new ApiError('Order status changed concurrently', { status: 409 }))
      .mockResolvedValueOnce({ data: orderPacking });

    renderAt('/orders/ord-1', STAFF_USER);
    expect(await screen.findByRole('heading', { name: 'ORD-20261230-00042' })).toBeInTheDocument();
    expect(screen.getByText('Velvet Matte Lipstick')).toBeInTheDocument();
    expect(screen.getByText('LPK-RUBY-01')).toBeInTheDocument();
    expect(screen.getByText('Collecting after 5 PM')).toBeInTheDocument();

    // Staff sees name & phone for pickup operations, but NOT customer email
    expect(screen.getByText('Aanya Verma')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.queryByText('aanya@example.com')).not.toBeInTheDocument();

    // Staff must NOT see Cancel Order, Mark No-Show, or Collect (not READY_FOR_PICKUP yet)
    expect(screen.queryByRole('button', { name: /cancel order/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark no-show/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /collect/i })).not.toBeInTheDocument();

    // Start Packing -> Conflict -> Retry -> Success
    fireEvent.click(screen.getByRole('button', { name: /start packing/i }));
    const confirmDialog = await screen.findByRole('dialog', { name: /start packing order/i });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /start packing/i }));
    expect(await within(confirmDialog).findByRole('alert')).toHaveTextContent(
      /changed concurrently/i
    );

    const btn = within(confirmDialog).getByRole('button', { name: /start packing/i });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(advanceSpy).toHaveBeenCalledTimes(2));
    expect(advanceSpy).toHaveBeenLastCalledWith('ord-1', 'PACKING');
    expect(await screen.findByText(/updated to packing/i)).toBeInTheDocument();
  });

  it('collects PAY_AT_STORE orders with exact tender method & persisted amount, and guards duplicate submissions', async () => {
    const readyOrder = makeOrder({ orderStatus: 'READY_FOR_PICKUP' });
    const collectedOrder = makeOrder({
      orderStatus: 'COLLECTED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      collectedAt: '2026-12-30T11:00:00.000Z',
    });

    vi.spyOn(ordersService, 'getAdminOrderById')
      .mockResolvedValueOnce({ data: readyOrder })
      .mockResolvedValueOnce({ data: collectedOrder });
    const collectSpy = vi.spyOn(ordersService, 'collectOrder').mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve({ data: collectedOrder }), 40))
    );

    renderAt('/orders/ord-1', STAFF_USER);
    fireEvent.click(await screen.findByRole('button', { name: /collect & hand over/i }));
    const dialog = await screen.findByRole('dialog', { name: /collect payment/i });

    // No editable amount input allowed; persisted ₹1,198.00 displayed
    expect(within(dialog).queryByLabelText(/amount/i)).not.toBeInTheDocument();
    expect(within(dialog).getByText('₹1,198.00')).toBeInTheDocument();

    const tenderSelect = within(dialog).getByLabelText(/payment tender method/i);
    expect(Array.from(tenderSelect.querySelectorAll('option')).map((o) => o.value)).toEqual([
      'CASH',
      'UPI',
      'CARD',
    ]);
    fireEvent.change(tenderSelect, { target: { value: 'UPI' } });

    const submitBtn = within(dialog).getByRole('button', { name: /collect ₹1,198\.00/i });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    await waitFor(() => expect(collectSpy).toHaveBeenCalledTimes(1));
    expect(collectSpy).toHaveBeenCalledWith('ord-1', { collectedMethod: 'UPI' });
    expect(await screen.findByText(/via upi\. order marked collected & paid/i)).toBeInTheDocument();
  });

  it('shows Admin paid cancellation warning as REFUND_PENDING without claiming refund succeeded, renders manual review & unknown refund status, and omits tokens', async () => {
    const paidOrder = makeOrder({
      paymentMethod: 'RAZORPAY',
      orderStatus: 'CONFIRMED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      needsManualReview: true,
      // Simulate unexpected secret field — UI must never render it
      guestAccessTokenHash: 'secret-hash-should-never-render',
      payments: [
        {
          id: 'pay-rzp',
          provider: 'RAZORPAY',
          method: 'upi',
          amountPaise: 119800,
          currency: 'INR',
          status: 'CAPTURED',
          refundStatus: 'UNKNOWN_PENDING_RECONCILIATION',
          capturedAt: '2026-12-30T09:05:00.000Z',
          recordedBy: null,
          createdAt: '2026-12-30T09:00:00.000Z',
        },
      ],
    });
    const cancelledPaidOrder = {
      ...paidOrder,
      orderStatus: 'CANCELLED',
      paymentStatus: 'REFUND_PENDING',
      cancelledReason: 'Customer request',
      cancelledBy: 'ADMIN',
    };

    vi.spyOn(ordersService, 'getAdminOrderById')
      .mockResolvedValueOnce({ data: paidOrder })
      .mockResolvedValueOnce({ data: cancelledPaidOrder });
    const cancelSpy = vi.spyOn(ordersService, 'adminCancelOrder').mockResolvedValueOnce({
      data: cancelledPaidOrder,
    });

    renderAt('/orders/ord-1', ADMIN_USER);
    expect(await screen.findByText(/manual review required/i)).toBeInTheDocument();
    // Admin continues seeing customer name, phone, and email
    expect(screen.getByText('Aanya Verma')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.getByText('aanya@example.com')).toBeInTheDocument();
    expect(screen.getByText(/unknown \(pending reconciliation\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/secret-hash-should-never-render/i)).not.toBeInTheDocument();

    // Open Cancel Order -> warns REFUND_PENDING & requires reason
    fireEvent.click(screen.getByRole('button', { name: /cancel order/i }));
    const dialog = await screen.findByRole('dialog', { name: /cancel order/i });
    expect(within(dialog).getByText(/refund_pending/i)).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText(/cancellation reason/i), {
      target: { value: 'Customer request' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /confirm cancellation/i }));
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith('ord-1', 'Customer request'));

    const statusAlert = await screen.findByText(/no automatic refund or restock/i);
    expect(statusAlert).toBeInTheDocument();
    expect(screen.queryByText(/refund succeeded/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /initiate refund/i })).not.toBeInTheDocument();
  });

  it('handles HTTP 403 cleanly on Orders listing without fabricated data', async () => {
    vi.spyOn(ordersService, 'listAdminOrders').mockRejectedValueOnce(
      new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' })
    );
    renderAt('/orders', STAFF_USER);
    expect(await screen.findByText(/access restricted/i)).toBeInTheDocument();
    expect(screen.queryByText(/ORD-/i)).not.toBeInTheDocument();
  });

  it('displays provider, refund reconciliation, and orphan metadata to Admin only and hides them from Staff', async () => {
    const richOrder = makeOrder({
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      needsManualReview: true,
      payments: [
        {
          id: 'pay-rich',
          provider: 'RAZORPAY',
          method: 'upi',
          amountPaise: 119800,
          currency: 'INR',
          status: 'CAPTURED',
          refundStatus: 'UNKNOWN_PENDING_RECONCILIATION',
          capturedAt: '2026-12-30T09:05:00.000Z',
          recordedBy: null,
          createdAt: '2026-12-30T09:00:00.000Z',
          razorpayOrderId: 'order_META_111',
          razorpayPaymentId: 'pay_META_222',
          razorpayRefundId: 'rfnd_META_333',
          initiationStatus: 'CREATED',
          initiationAttemptCount: 2,
          reconciliationLastCheckedAt: '2026-12-30T09:20:00.000Z',
          refundLastCheckedAt: '2026-12-30T09:25:00.000Z',
          refundProcessedAt: null,
          refundFailureReason: 'Refund timeout awaiting reconciliation',
          orphanProviderOrderIds: ['order_ORPH_555'],
          orphanPaymentDetails: [
            {
              razorpayOrderId: 'order_ORPH_555',
              razorpayPaymentId: 'pay_ORPH_666',
              amountPaise: 119800,
              currency: 'INR',
              status: 'captured',
              refundStatus: 'PENDING_REVIEW',
              razorpayRefundId: null,
              refundLastCheckedAt: null,
              refundProcessedAt: null,
              refundFailureReason: null,
            },
          ],
          refundIdempotencyKey: 'must-never-render-key',
          initiationLeaseToken: 'must-never-render-lease',
        },
      ],
    });

    vi.spyOn(ordersService, 'getAdminOrderById').mockResolvedValueOnce({ data: richOrder });
    const { unmount } = renderAt('/orders/ord-1', ADMIN_USER);
    const metaSection = await screen.findByLabelText(/provider and reconciliation metadata/i);
    expect(within(metaSection).getByText('order_META_111')).toBeInTheDocument();
    expect(within(metaSection).getByText('pay_META_222')).toBeInTheDocument();
    expect(within(metaSection).getByText('rfnd_META_333')).toBeInTheDocument();
    expect(
      within(metaSection).getByText(/refund timeout awaiting reconciliation/i)
    ).toBeInTheDocument();
    expect(within(metaSection).getAllByText('order_ORPH_555').length).toBeGreaterThanOrEqual(1);
    expect(within(metaSection).getByText('pay_ORPH_666')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /initiate refund/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/must-never-render/i)).not.toBeInTheDocument();
    unmount();

    // Staff must NOT see provider or reconciliation metadata even if present
    vi.spyOn(ordersService, 'getAdminOrderById').mockResolvedValueOnce({ data: richOrder });
    renderAt('/orders/ord-1', STAFF_USER);
    expect(await screen.findByRole('heading', { name: 'ORD-20261230-00042' })).toBeInTheDocument();
    expect(
      screen.queryByLabelText(/provider and reconciliation metadata/i)
    ).not.toBeInTheDocument();
    expect(screen.queryByText('order_META_111')).not.toBeInTheDocument();
    expect(screen.queryByText('pay_ORPH_666')).not.toBeInTheDocument();
  });
});
