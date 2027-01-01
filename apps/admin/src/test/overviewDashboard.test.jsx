import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { adminRouteDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as reportsService from '../features/reports/reportsService.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';
import { formatBpsPercent, formatCount, formatINR } from '../lib/format.js';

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

function makeSummaryPayload(overrides = {}) {
  return {
    data: {
      dateRange: { from: '2026-12-01', to: '2026-12-30', timezone: 'UTC' },
      revenuePaise: 368000,
      grossCapturedPaise: 468000,
      refundedPaise: 70000,
      refundedOrdersCount: 1,
      totalOrders: 9,
      paidOrdersCount: 4,
      pendingPickups: 3,
      pendingPickupsBreakdown: { confirmed: 1, packing: 1, readyForPickup: 1 },
      lowStockCount: 2,
      needsManualReviewCount: 1,
      refundPendingCount: 2,
      refundPendingPaise: 55000,
      orphanRefundPendingCount: 1,
      orphanRefundPendingPaise: 178000,
      ...overrides,
    },
  };
}

function makeSalesPayload(overrides = {}) {
  return {
    data: {
      dateRange: { from: '2026-12-01', to: '2026-12-03', timezone: 'UTC' },
      groupBy: 'day',
      series: [
        { bucket: '2026-12-01', revenuePaise: 178000, grossCapturedPaise: 248000, refundedPaise: 0, orderCount: 1 },
        { bucket: '2026-12-02', revenuePaise: 150000, grossCapturedPaise: 180000, refundedPaise: 0, orderCount: 2 },
        { bucket: '2026-12-03', revenuePaise: 40000, grossCapturedPaise: 40000, refundedPaise: 70000, orderCount: 1 },
      ],
      totals: {
        revenuePaise: 368000,
        grossCapturedPaise: 468000,
        refundedPaise: 70000,
        orderCount: 4,
      },
      ...overrides,
    },
  };
}

function makeTopProductsPayload(overrides = {}) {
  return {
    data: {
      dateRange: { from: '2026-12-01', to: '2026-12-30', timezone: 'UTC' },
      sortBy: 'revenue',
      limit: 10,
      revenueBasis: 'PRE_TAX_ITEM_LINE_TOTAL',
      items: [
        {
          productId: 'prod-1',
          name: 'Glow Serum',
          brandName: 'Aura',
          categoryName: 'Skincare',
          imageUrl: null,
          quantitySold: 3,
          revenuePaise: 190000,
          orderCount: 3,
        },
        {
          productId: 'prod-2',
          name: 'Velvet Lipstick',
          brandName: 'Aura',
          categoryName: 'Lips',
          imageUrl: null,
          quantitySold: 4,
          revenuePaise: 160000,
          orderCount: 2,
        },
      ],
      ...overrides,
    },
  };
}

function makeBreakdownPayload(overrides = {}) {
  return {
    data: {
      dateRange: { from: '2026-12-01', to: '2026-12-30', timezone: 'UTC' },
      items: [
        { method: 'RAZORPAY', revenuePaise: 178000, orderCount: 1, shareBps: 4837 },
        { method: 'CASH', revenuePaise: 50000, orderCount: 1, shareBps: 1359 },
        { method: 'UPI', revenuePaise: 100000, orderCount: 1, shareBps: 2717 },
        { method: 'CARD', revenuePaise: 40000, orderCount: 1, shareBps: 1087 },
      ],
      totalRevenuePaise: 368000,
      totalOrderCount: 4,
      ...overrides,
    },
  };
}

function renderOverviewForUser(user) {
  vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(async () => {
    setAccessToken('jwt-token');
    return { status: 'authenticated', accessToken: 'jwt-token', user, error: null };
  });
  vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValueOnce({ data: user });

  const router = createMemoryRouter(adminRouteDefinitions, { initialEntries: ['/'] });
  return render(
    <AdminAuthProvider autoRestore>
      <RouterProvider router={router} />
    </AdminAuthProvider>
  );
}

describe('Admin Overview Dashboard & Reporting (Phase 5B)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('formats paise as INR accurately and distinguishes unavailable values from zero', () => {
    expect(formatINR(0)).toBe('₹0.00');
    expect(formatINR(123456)).toBe('₹1,234.56');
    expect(formatINR(null)).toBe('—');
    expect(formatINR(undefined)).toBe('—');
    expect(formatCount(0)).toBe('0');
    expect(formatCount(null)).toBe('—');
    expect(formatBpsPercent(4837)).toBe('48.4%');
  });

  it('shows honest loading states without fake ₹0.00 values, then renders Admin KPIs, chart, top products, and payment breakdown', async () => {
    let resolveSummary;
    vi.spyOn(reportsService, 'fetchSummaryReport').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSummary = resolve;
        })
    );
    vi.spyOn(reportsService, 'fetchSalesReport').mockResolvedValueOnce(makeSalesPayload());
    vi.spyOn(reportsService, 'fetchTopProductsReport').mockResolvedValueOnce(
      makeTopProductsPayload()
    );
    vi.spyOn(reportsService, 'fetchPaymentBreakdownReport').mockResolvedValueOnce(
      makeBreakdownPayload()
    );

    renderOverviewForUser(ADMIN_USER);

    expect(
      await screen.findByRole('status', { name: /loading recognized revenue/i })
    ).toBeInTheDocument();
    // Never show fake ₹0.00 KPI while loading
    expect(screen.queryByText('₹0.00')).not.toBeInTheDocument();

    await waitFor(() => expect(resolveSummary).toBeTypeOf('function'));
    resolveSummary(makeSummaryPayload());

    await waitFor(() =>
      expect(screen.getAllByText('₹3,680.00').length).toBeGreaterThanOrEqual(2)
    );
    expect(screen.getByText('₹4,680.00')).toBeInTheDocument(); // Gross Captured
    expect(screen.getAllByText('₹700.00').length).toBeGreaterThanOrEqual(2); // Refunds Processed (strip + table)
    expect(screen.getByText('₹550.00')).toBeInTheDocument(); // Refunds Pending
    expect(screen.getAllByText('₹1,780.00').length).toBeGreaterThanOrEqual(2); // Orphan Refunds Pending + Razorpay breakdown

    // Chart rendered with accessible image label
    expect(
      screen.getByRole('img', { name: /sales trend chart grouped by day in utc/i })
    ).toBeInTheDocument();

    // Payment breakdown shows all 4 methods with server percentages
    expect(screen.getByText('Razorpay (Online)')).toBeInTheDocument();
    expect(screen.getByText('Cash (In-Store)')).toBeInTheDocument();
    expect(screen.getByText('UPI (In-Store)')).toBeInTheDocument();
    expect(screen.getByText('Card (In-Store)')).toBeInTheDocument();
    expect(screen.getByText('48.4%')).toBeInTheDocument();

    // Top products render snapshot revenue and pre-tax heading
    expect(screen.getByText('Pre-tax Item Revenue')).toBeInTheDocument();
    expect(screen.getByText('Glow Serum')).toBeInTheDocument();
    expect(screen.getByText('Velvet Lipstick')).toBeInTheDocument();
    expect(screen.getByText('₹1,900.00')).toBeInTheDocument();
  });

  it('renders clean empty states distinctly from errors when dataset has no sales', async () => {
    vi.spyOn(reportsService, 'fetchSummaryReport').mockResolvedValueOnce(
      makeSummaryPayload({
        revenuePaise: 0,
        grossCapturedPaise: 0,
        refundedPaise: 0,
        refundedOrdersCount: 0,
        totalOrders: 0,
        paidOrdersCount: 0,
        pendingPickups: 0,
        pendingPickupsBreakdown: { confirmed: 0, packing: 0, readyForPickup: 0 },
        lowStockCount: 0,
        needsManualReviewCount: 0,
        refundPendingCount: 0,
        refundPendingPaise: 0,
        orphanRefundPendingCount: 0,
        orphanRefundPendingPaise: 0,
      })
    );
    vi.spyOn(reportsService, 'fetchSalesReport').mockResolvedValueOnce(
      makeSalesPayload({
        series: [
          { bucket: '2026-12-01', revenuePaise: 0, grossCapturedPaise: 0, refundedPaise: 0, orderCount: 0 },
        ],
        totals: { revenuePaise: 0, grossCapturedPaise: 0, refundedPaise: 0, orderCount: 0 },
      })
    );
    vi.spyOn(reportsService, 'fetchTopProductsReport').mockResolvedValueOnce(
      makeTopProductsPayload({ items: [] })
    );
    vi.spyOn(reportsService, 'fetchPaymentBreakdownReport').mockResolvedValueOnce(
      makeBreakdownPayload({
        items: [
          { method: 'RAZORPAY', revenuePaise: 0, orderCount: 0, shareBps: 0 },
          { method: 'CASH', revenuePaise: 0, orderCount: 0, shareBps: 0 },
          { method: 'UPI', revenuePaise: 0, orderCount: 0, shareBps: 0 },
          { method: 'CARD', revenuePaise: 0, orderCount: 0, shareBps: 0 },
        ],
        totalRevenuePaise: 0,
        totalOrderCount: 0,
      })
    );

    renderOverviewForUser(ADMIN_USER);

    expect(await screen.findByText(/no sales recorded in this range/i)).toBeInTheDocument();
    expect(screen.getByText(/no captured payments yet/i)).toBeInTheDocument();
    expect(screen.getByText(/no product sales in this range/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('distinguishes API failures from zero values and allows retrying', async () => {
    const summarySpy = vi
      .spyOn(reportsService, 'fetchSummaryReport')
      .mockRejectedValueOnce(new ApiError('Server unavailable', { status: 503 }))
      .mockResolvedValueOnce(makeSummaryPayload({ revenuePaise: 120000, paidOrdersCount: 1 }));
    vi.spyOn(reportsService, 'fetchSalesReport').mockRejectedValue(
      new ApiError('Series failed', { status: 500 })
    );
    vi.spyOn(reportsService, 'fetchTopProductsReport').mockRejectedValue(
      new ApiError('Top products failed', { status: 500 })
    );
    vi.spyOn(reportsService, 'fetchPaymentBreakdownReport').mockRejectedValue(
      new ApiError('Breakdown failed', { status: 500 })
    );

    renderOverviewForUser(ADMIN_USER);

    expect(await screen.findByText(/summary kpis could not be loaded/i)).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(5);
    expect(screen.queryByText('₹0.00')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /refresh reports/i }));
    await waitFor(() => expect(summarySpy).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('₹1,200.00')).toBeInTheDocument();
  });

  it('handles HTTP 403 from reporting endpoints safely without fake metrics', async () => {
    vi.spyOn(reportsService, 'fetchSummaryReport').mockRejectedValueOnce(
      new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' })
    );
    vi.spyOn(reportsService, 'fetchSalesReport').mockRejectedValueOnce(
      new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' })
    );
    vi.spyOn(reportsService, 'fetchTopProductsReport').mockRejectedValueOnce(
      new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' })
    );
    vi.spyOn(reportsService, 'fetchPaymentBreakdownReport').mockRejectedValueOnce(
      new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' })
    );

    renderOverviewForUser(ADMIN_USER);

    expect(await screen.findByText(/access restricted/i)).toBeInTheDocument();
    expect(screen.getByText(/http 403/i)).toBeInTheDocument();
    expect(screen.queryByText('₹0.00')).not.toBeInTheDocument();
  });

  it('validates custom UTC date ranges and refreshes reports when filters, grouping, or ranking change', async () => {
    const summarySpy = vi
      .spyOn(reportsService, 'fetchSummaryReport')
      .mockResolvedValue(makeSummaryPayload());
    const salesSpy = vi
      .spyOn(reportsService, 'fetchSalesReport')
      .mockResolvedValue(makeSalesPayload());
    const topSpy = vi
      .spyOn(reportsService, 'fetchTopProductsReport')
      .mockResolvedValue(makeTopProductsPayload());
    vi.spyOn(reportsService, 'fetchPaymentBreakdownReport').mockResolvedValue(
      makeBreakdownPayload()
    );

    renderOverviewForUser(ADMIN_USER);
    await screen.findAllByText('₹3,680.00');

    // Invalid custom range (from > to) shows inline validation error without re-fetching
    const fromInput = screen.getByLabelText(/from \(utc\)/i);
    const toInput = screen.getByLabelText(/to \(utc\)/i);
    fireEvent.change(fromInput, { target: { value: '2026-12-20' } });
    fireEvent.change(toInput, { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/on or before/i);
    expect(summarySpy).toHaveBeenCalledTimes(1);

    // Valid custom range re-fetches all endpoints
    fireEvent.change(fromInput, { target: { value: '2026-12-01' } });
    fireEvent.change(toInput, { target: { value: '2026-12-15' } });
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }));
    await waitFor(() =>
      expect(summarySpy).toHaveBeenLastCalledWith(
        { from: '2026-12-01', to: '2026-12-15' },
        expect.anything()
      )
    );

    // Switch sales trend to Monthly
    fireEvent.click(screen.getByRole('button', { name: /^monthly$/i }));
    await waitFor(() =>
      expect(salesSpy).toHaveBeenLastCalledWith(
        { from: '2026-12-01', to: '2026-12-15', groupBy: 'month' },
        expect.anything()
      )
    );

    // Switch top products ranking to By Quantity
    fireEvent.click(screen.getByRole('button', { name: /by quantity/i }));
    await waitFor(() =>
      expect(topSpy).toHaveBeenLastCalledWith(
        { from: '2026-12-01', to: '2026-12-15', sortBy: 'quantity', limit: 10 },
        expect.anything()
      )
    );

    // Preset button updates range
    fireEvent.click(screen.getByRole('button', { name: /^7d$/i }));
    await waitFor(() => expect(summarySpy).toHaveBeenCalledTimes(3));
  });

  it('renders Staff operational overview without calling Admin-only reporting endpoints', async () => {
    const summarySpy = vi.spyOn(reportsService, 'fetchSummaryReport');
    const salesSpy = vi.spyOn(reportsService, 'fetchSalesReport');
    const topSpy = vi.spyOn(reportsService, 'fetchTopProductsReport');
    const breakdownSpy = vi.spyOn(reportsService, 'fetchPaymentBreakdownReport');

    const staffSpy = vi
      .spyOn(reportsService, 'fetchStaffOperationalOverview')
      .mockResolvedValueOnce({
        pendingPickups: 5,
        confirmedCount: 2,
        packingCount: 1,
        readyForPickupCount: 2,
        lowStockCount: 1,
        lowStockItems: [
          {
            variantId: 'var-1',
            productName: 'Rose Lip Tint',
            label: 'Berry',
            sku: 'RLT-BRY',
            availableQuantity: 2,
            lowStockThreshold: 5,
          },
        ],
      });

    renderOverviewForUser(STAFF_USER);

    expect(await screen.findByText('Rose Lip Tint')).toBeInTheDocument();
    expect(screen.getByText('RLT-BRY')).toBeInTheDocument();
    expect(
      screen.getByText(/financial and sales reports require admin access/i)
    ).toBeInTheDocument();

    const table = screen.getByRole('table');
    expect(within(table).getByText('Berry')).toBeInTheDocument();

    expect(staffSpy).toHaveBeenCalledTimes(1);
    expect(summarySpy).not.toHaveBeenCalled();
    expect(salesSpy).not.toHaveBeenCalled();
    expect(topSpy).not.toHaveBeenCalled();
    expect(breakdownSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/recognized revenue/i)).not.toBeInTheDocument();
  });
});
