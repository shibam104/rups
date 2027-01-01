import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { adminRouteDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as reportsService from '../features/reports/reportsService.js';
import * as catalogService from '../features/catalog/catalogService.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';

function stubEmptyAdminReports() {
  vi.spyOn(reportsService, 'fetchSummaryReport').mockResolvedValue({
    data: {
      dateRange: { from: '2026-12-01', to: '2026-12-30', timezone: 'UTC' },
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
    },
  });
  vi.spyOn(reportsService, 'fetchSalesReport').mockResolvedValue({
    data: {
      dateRange: { from: '2026-12-01', to: '2026-12-30', timezone: 'UTC' },
      groupBy: 'day',
      series: [],
      totals: { revenuePaise: 0, grossCapturedPaise: 0, refundedPaise: 0, orderCount: 0 },
    },
  });
  vi.spyOn(reportsService, 'fetchTopProductsReport').mockResolvedValue({
    data: {
      dateRange: { from: '2026-12-01', to: '2026-12-30', timezone: 'UTC' },
      sortBy: 'revenue',
      limit: 10,
      revenueBasis: 'PRE_TAX_ITEM_LINE_TOTAL',
      items: [],
    },
  });
  vi.spyOn(reportsService, 'fetchPaymentBreakdownReport').mockResolvedValue({
    data: {
      dateRange: { from: '2026-12-01', to: '2026-12-30', timezone: 'UTC' },
      items: [
        { method: 'RAZORPAY', revenuePaise: 0, orderCount: 0, shareBps: 0 },
        { method: 'CASH', revenuePaise: 0, orderCount: 0, shareBps: 0 },
        { method: 'UPI', revenuePaise: 0, orderCount: 0, shareBps: 0 },
        { method: 'CARD', revenuePaise: 0, orderCount: 0, shareBps: 0 },
      ],
      totalRevenuePaise: 0,
      totalOrderCount: 0,
    },
  });
}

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

function renderAt(path, { autoRestore = false } = {}) {
  const router = createMemoryRouter(adminRouteDefinitions, { initialEntries: [path] });
  return {
    router,
    ...render(
      <AdminAuthProvider autoRestore={autoRestore}>
        <RouterProvider router={router} />
      </AdminAuthProvider>
    ),
  };
}

describe('Admin route protection, login UI & layout (Phase 5A)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('waits for session initialization without rendering protected content and redirects unauthenticated users to /login', async () => {
    let resolveRefresh;
    vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        })
    );

    const { router } = renderAt('/orders', { autoRestore: true });
    expect(screen.getByText(/verifying admin session/i)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: /admin navigation/i })).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/orders');

    await act(async () => {
      resolveRefresh({
        status: 'unauthenticated',
        accessToken: null,
        user: null,
        error: new ApiError('No cookie', { status: 401, code: 'REFRESH_TOKEN_REQUIRED' }),
      });
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(screen.queryByRole('navigation', { name: /admin navigation/i })).not.toBeInTheDocument();
  });

  it('handles invalid credentials safely, allows ADMIN login, shows sidebar with all 8 destinations, mobile drawer with Escape, and live overview', async () => {
    stubEmptyAdminReports();
    vi.spyOn(authService, 'loginRequest')
      .mockRejectedValueOnce(
        new ApiError('Invalid email or password', { status: 401, code: 'INVALID_CREDENTIALS' })
      )
      .mockResolvedValueOnce({ data: { user: ADMIN_USER, accessToken: 'admin-jwt' } });
    vi.spyOn(authService, 'logoutRequest').mockResolvedValueOnce({ data: null });

    const { router } = renderAt('/login');

    fireEvent.change(screen.getByLabelText(/work email/i), {
      target: { value: 'admin@shop.test' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'wrong-pass' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid email or password/i);

    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'CorrectPass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(
      await screen.findByRole('heading', { level: 1, name: /welcome, priya admin/i })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 2, name: /recognized revenue & orders/i })
    ).toBeInTheDocument();

    // All 8 navigation links exist in sidebar
    const nav = screen.getByRole('navigation', { name: /admin navigation/i });
    for (const label of [
      'Overview',
      'Products',
      'Categories',
      'Brands',
      'Inventory',
      'Orders',
      'Media',
      'Settings',
    ]) {
      expect(nav).toHaveTextContent(label);
    }

    // Mobile drawer opens and closes on Escape
    fireEvent.click(screen.getByRole('button', { name: /open navigation menu/i }));
    expect(screen.getByRole('dialog', { name: /admin navigation menu/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /admin navigation menu/i })).not.toBeInTheDocument();

    // Account menu logout works cleanly
    fireEvent.click(screen.getByRole('button', { name: /priya admin/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /sign out/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('allows STAFF users into the shared admin shell, read-only catalog, and placeholder pages', async () => {
    vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(async () => {
      setAccessToken('staff-jwt');
      return { status: 'authenticated', accessToken: 'staff-jwt', user: STAFF_USER, error: null };
    });
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValueOnce({ data: STAFF_USER });
    vi.spyOn(catalogService, 'listCategories').mockResolvedValue({ data: [] });
    vi.spyOn(catalogService, 'listBrands').mockResolvedValue({ data: [] });
    vi.spyOn(catalogService, 'listProducts').mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
    });

    renderAt('/products', { autoRestore: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Products' })).toBeInTheDocument();
    expect(screen.getByText('Staff')).toBeInTheDocument();
    expect(screen.getByText(/read-only view/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new product/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: /^media$/i }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Media Library' })).toBeInTheDocument();
    expect(screen.getByText(/access restricted/i)).toBeInTheDocument();
  });

  it('moves focus into mobile drawer, traps Tab/Shift+Tab, cleans up listener, and restores focus across close button, Escape, backdrop, and nav selection', async () => {
    stubEmptyAdminReports();
    vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(async () => {
      setAccessToken('admin-jwt');
      return { status: 'authenticated', accessToken: 'admin-jwt', user: ADMIN_USER, error: null };
    });
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValueOnce({ data: ADMIN_USER });

    const { router, unmount } = renderAt('/', { autoRestore: true });
    await screen.findByRole('heading', { level: 1, name: /welcome, priya admin/i });

    const openBtn = screen.getByRole('button', { name: /open navigation menu/i });

    // 1. Open -> focus moves to close button; Shift+Tab wraps to last link; Tab wraps back to close button
    openBtn.focus();
    fireEvent.click(openBtn);
    const drawerDialog = screen.getByRole('dialog', { name: /admin navigation menu/i });
    const closeBtn = screen.getByRole('button', { name: /close navigation menu/i });
    expect(closeBtn).toHaveFocus();

    const drawerLinks = Array.from(drawerDialog.querySelectorAll('a[href]'));
    const lastLink = drawerLinks[drawerLinks.length - 1];

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(lastLink).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Tab' });
    expect(closeBtn).toHaveFocus();

    // If focus tries to slip outside the open drawer, focusin/Tab keeps it inside
    openBtn.focus();
    expect(closeBtn).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(closeBtn).toHaveFocus();

    // Close via close button restores focus to openBtn
    fireEvent.click(closeBtn);
    expect(screen.queryByRole('dialog', { name: /admin navigation menu/i })).not.toBeInTheDocument();
    expect(openBtn).toHaveFocus();

    // 2. Close via Escape restores focus to openBtn
    fireEvent.click(openBtn);
    expect(screen.getByRole('dialog', { name: /admin navigation menu/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /admin navigation menu/i })).not.toBeInTheDocument();
    expect(openBtn).toHaveFocus();

    // 3. Close via backdrop click restores focus to openBtn
    fireEvent.click(openBtn);
    fireEvent.click(screen.getByTestId('mobile-drawer-backdrop'));
    expect(screen.queryByRole('dialog', { name: /admin navigation menu/i })).not.toBeInTheDocument();
    expect(openBtn).toHaveFocus();

    // 4. Selecting a navigation link closes drawer, navigates, and restores focus to openBtn
    fireEvent.click(openBtn);
    const activeDrawer = screen.getByRole('dialog', { name: /admin navigation menu/i });
    const ordersDrawerLink = Array.from(activeDrawer.querySelectorAll('a[href="/orders"]'))[0];
    fireEvent.click(ordersDrawerLink);
    await waitFor(() => expect(router.state.location.pathname).toBe('/orders'));
    expect(screen.queryByRole('dialog', { name: /admin navigation menu/i })).not.toBeInTheDocument();
    expect(openBtn).toHaveFocus();

    // 5. Desktop navigation still exists and unmount cleans up listener cleanly
    expect(screen.getByRole('navigation', { name: /admin navigation/i })).toBeInTheDocument();
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    fireEvent.click(openBtn);
    unmount();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('focusin', expect.any(Function));
  });

  it('contains programmatic focus inside the mobile drawer via focusin, allows internal movement, and removes the listener on close and unmount', async () => {
    stubEmptyAdminReports();
    vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(async () => {
      setAccessToken('admin-jwt');
      return { status: 'authenticated', accessToken: 'admin-jwt', user: ADMIN_USER, error: null };
    });
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValueOnce({ data: ADMIN_USER });

    const { unmount } = renderAt('/', { autoRestore: true });
    await screen.findByRole('heading', { level: 1, name: /welcome, priya admin/i });

    const openBtn = screen.getByRole('button', { name: /open navigation menu/i });
    const profileBtn = screen.getByRole('button', { name: /priya admin/i });

    openBtn.focus();
    fireEvent.click(openBtn);

    const drawerDialog = screen.getByRole('dialog', { name: /admin navigation menu/i });
    const closeBtn = screen.getByRole('button', { name: /close navigation menu/i });
    const drawerLinks = Array.from(drawerDialog.querySelectorAll('a[href]'));
    const ordersLink = drawerLinks.find((el) => el.getAttribute('href') === '/orders');
    const lastLink = drawerLinks[drawerLinks.length - 1];

    expect(closeBtn).toHaveFocus();

    // Normal focus movement inside the drawer continues to work without interference
    ordersLink.focus();
    expect(ordersLink).toHaveFocus();
    lastLink.focus();
    expect(lastLink).toHaveFocus();

    // Attempting to programmatically focus elements outside the drawer pulls focus back inside
    profileBtn.focus();
    expect(closeBtn).toHaveFocus();
    openBtn.focus();
    expect(closeBtn).toHaveFocus();

    // Closing removes focusin listener and allows normal focus outside the drawer
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    fireEvent.click(closeBtn);
    expect(screen.queryByRole('dialog', { name: /admin navigation menu/i })).not.toBeInTheDocument();
    expect(removeSpy).toHaveBeenCalledWith('focusin', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));

    profileBtn.focus();
    expect(profileBtn).toHaveFocus();

    // Unmounting while open also removes focusin and keydown listeners
    removeSpy.mockClear();
    fireEvent.click(openBtn);
    expect(screen.getByRole('dialog', { name: /admin navigation menu/i })).toBeInTheDocument();
    unmount();
    expect(removeSpy).toHaveBeenCalledWith('focusin', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
  });
});
