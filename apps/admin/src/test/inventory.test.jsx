import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { adminRouteDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as catalogService from '../features/catalog/catalogService.js';
import * as inventoryService from '../features/inventory/inventoryService.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';
import {
  MANUAL_ADJUSTMENT_TYPES,
  computeProjectedStock,
  getStockStatus,
} from '../features/inventory/inventoryConstants.js';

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

const PROD_1 = {
  id: '507f1f77bcf86cd799439011',
  name: 'Velvet Lipstick',
  slug: 'velvet-lipstick',
  isActive: true,
  isArchived: false,
  variants: [
    {
      id: '507f1f77bcf86cd799439021',
      sku: 'LPK-RUBY',
      label: 'Ruby',
      optionValues: { Shade: 'Ruby' },
      stockQuantity: 10,
      reservedQuantity: 6,
      availableQuantity: 4,
      lowStockThreshold: 5,
      inStock: true,
      isActive: true,
      isArchived: false,
    },
    {
      id: '507f1f77bcf86cd799439022',
      sku: 'LPK-ROSE',
      label: 'Rose',
      optionValues: { Shade: 'Rose' },
      stockQuantity: 2,
      reservedQuantity: 2,
      availableQuantity: 0,
      lowStockThreshold: 3,
      inStock: false,
      isActive: true,
      isArchived: false,
    },
  ],
};

const LOW_STOCK_ITEMS = [
  {
    variantId: '507f1f77bcf86cd799439021',
    productId: '507f1f77bcf86cd799439011',
    productName: 'Velvet Lipstick',
    productSlug: 'velvet-lipstick',
    sku: 'LPK-RUBY',
    label: 'Ruby',
    stockQuantity: 10,
    reservedQuantity: 6,
    availableQuantity: 4,
    lowStockThreshold: 5,
  },
  {
    variantId: '507f1f77bcf86cd799439022',
    productId: '507f1f77bcf86cd799439011',
    productName: 'Velvet Lipstick',
    productSlug: 'velvet-lipstick',
    sku: 'LPK-ROSE',
    label: 'Rose',
    stockQuantity: 2,
    reservedQuantity: 2,
    availableQuantity: 0,
    lowStockThreshold: 3,
  },
];

const SAMPLE_TX = [
  {
    id: '507f1f77bcf86cd799439099',
    productId: '507f1f77bcf86cd799439011',
    variantId: '507f1f77bcf86cd799439021',
    orderId: null,
    type: 'RESTOCK',
    stockDelta: 10,
    reservedDelta: 0,
    stockAfter: 10,
    reservedAfter: 6,
    reason: 'PO-402 supplier delivery',
    performedBy: 'admin-1',
    createdAt: '2026-12-20T10:00:00.000Z',
  },
];

function renderInventoryForUser(user) {
  vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(async () => {
    setAccessToken('jwt-token');
    return { status: 'authenticated', accessToken: 'jwt-token', user, error: null };
  });
  vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValueOnce({ data: user });

  const router = createMemoryRouter(adminRouteDefinitions, { initialEntries: ['/inventory'] });
  return render(
    <AdminAuthProvider autoRestore>
      <RouterProvider router={router} />
    </AdminAuthProvider>
  );
}

describe('Admin Inventory Management (Phase 5D)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('computes stock projection guards and low/out-of-stock statuses accurately', () => {
    expect(getStockStatus(0, 5).label).toBe('Out of Stock');
    expect(getStockStatus(5, 5).label).toBe('Low Stock');
    expect(getStockStatus(6, 5).label).toBe('In Stock');

    expect(
      computeProjectedStock({ stockQuantity: 10, reservedQuantity: 6, type: 'ADJUST_OUT', quantity: 5 })
    ).toMatchObject({ valid: false });
    expect(
      computeProjectedStock({ stockQuantity: 10, reservedQuantity: 6, type: 'ADJUST_OUT', quantity: 4 })
    ).toMatchObject({ valid: true, stockDelta: -4, nextStock: 6, nextAvailable: 0 });
    expect(
      computeProjectedStock({ stockQuantity: 2, reservedQuantity: 0, type: 'INITIAL_STOCK', quantity: 5 })
    ).toMatchObject({ valid: false });
    expect(
      computeProjectedStock({ stockQuantity: 0, reservedQuantity: 0, type: 'INITIAL_STOCK', quantity: 5 })
    ).toMatchObject({ valid: true, stockDelta: 5, nextStock: 5, nextAvailable: 5 });
  });

  it('renders Admin overview with honest unavailable-totals note, stale-response guard, two-step adjustment confirmation, conflict error, duplicate guard, and refresh', async () => {
    const lowSpy = vi.spyOn(inventoryService, 'listLowStockVariants').mockResolvedValue({
      data: LOW_STOCK_ITEMS,
      pagination: { page: 1, limit: 20, total: 2, totalPages: 1, hasNext: false, hasPrev: false },
    });
    vi.spyOn(inventoryService, 'listTransactions').mockResolvedValue({
      data: SAMPLE_TX,
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
    });

    let resolveStale;
    const listProductsSpy = vi
      .spyOn(catalogService, 'listProducts')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          })
      )
      .mockResolvedValue({
        data: [PROD_1],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      });

    const updateProductSpy = vi.spyOn(catalogService, 'updateProduct');
    const updateVariantSpy = vi.spyOn(catalogService, 'updateVariant');
    const adjustSpy = vi
      .spyOn(inventoryService, 'adjustStock')
      .mockRejectedValueOnce(
        new ApiError('Stock adjustment would reduce physical stock below reserved quantity', {
          status: 409,
          code: 'INSUFFICIENT_UNRESERVED_STOCK',
        })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  data: {
                    variant: {
                      variantId: '507f1f77bcf86cd799439021',
                      sku: 'LPK-RUBY',
                      stockQuantity: 15,
                      reservedQuantity: 6,
                      availableQuantity: 9,
                    },
                    transaction: { id: 'tx-new-1' },
                  },
                }),
              40
            )
          )
      );

    renderInventoryForUser(ADMIN_USER);

    // Wait for page mount, trigger newer search BEFORE initial stale request resolves
    const searchInput = await screen.findByLabelText(/search products/i);
    fireEvent.change(searchInput, { target: { value: 'Velvet' } });
    expect(await screen.findByText('LPK-RUBY')).toBeInTheDocument();

    await act(async () => {
      resolveStale({
        data: [{ ...PROD_1, name: 'STALE PRODUCT', variants: [{ ...PROD_1.variants[0], sku: 'STALE-SKU' }] }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      });
    });
    expect(screen.queryByText('STALE-SKU')).not.toBeInTheDocument();
    expect(screen.getByText(/store-wide totals unavailable/i)).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getByText('Low Stock')).toBeInTheDocument();
    expect(within(table).getByText('Out of Stock')).toBeInTheDocument();

    // Open Adjust Stock dialog on LPK-RUBY (stock 10, reserved 6, available 4)
    const rubyRow = screen.getByText('LPK-RUBY').closest('tr');
    fireEvent.click(within(rubyRow).getByRole('button', { name: /adjust stock/i }));
    const dialog = await screen.findByRole('dialog', { name: /adjust variant stock/i });

    // Confirm dropdown lists ONLY supported MANUAL_ADJUSTMENT_TYPES
    const typeSelect = within(dialog).getByLabelText(/adjustment type/i);
    const optionValues = Array.from(typeSelect.querySelectorAll('option')).map((o) => o.value);
    expect(optionValues).toEqual(MANUAL_ADJUSTMENT_TYPES);

    // Reject invalid quantity (0 and fractional)
    fireEvent.change(within(dialog).getByLabelText(/^quantity/i), { target: { value: '0' } });
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: 'Count check' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /review adjustment/i }));
    expect(await within(dialog).findByText(/positive whole number/i)).toBeInTheDocument();

    // Reject ADJUST_OUT below reservedQuantity (10 - 5 = 5 < 6)
    fireEvent.change(typeSelect, { target: { value: 'ADJUST_OUT' } });
    fireEvent.change(within(dialog).getByLabelText(/^quantity/i), { target: { value: '5' } });
    expect(await within(dialog).findByText(/cannot reduce physical stock below 6/i)).toBeInTheDocument();

    // Valid RESTOCK -> Review -> Confirm hits backend conflict 409
    fireEvent.change(typeSelect, { target: { value: 'RESTOCK' } });
    fireEvent.change(within(dialog).getByLabelText(/^quantity/i), { target: { value: '5' } });
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: 'Supplier PO-901' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /review adjustment/i }));
    expect(await screen.findByRole('dialog', { name: /confirm stock adjustment/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /confirm & apply/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/below reserved quantity/i);
    expect(adjustSpy).toHaveBeenCalledTimes(1);

    // Retry confirm (double-click protected): called strictly once more, refreshes counts/lists
    const confirmBtn = screen.getByRole('button', { name: /confirm & apply/i });
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(adjustSpy).toHaveBeenCalledTimes(2));

    expect(adjustSpy).toHaveBeenLastCalledWith({
      variantId: '507f1f77bcf86cd799439021',
      type: 'RESTOCK',
      quantity: 5,
      reason: 'Supplier PO-901',
    });
    expect(updateProductSpy).not.toHaveBeenCalled();
    expect(updateVariantSpy).not.toHaveBeenCalled();

    expect(await screen.findByText(/tx-new-1/i)).toBeInTheDocument();
    await waitFor(() => expect(lowSpy.mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(listProductsSpy.mock.calls.length).toBeGreaterThanOrEqual(3));
  });

  it('supports Low Stock tab navigation to History and read-only Transaction History filtering with zero edit/delete actions', async () => {
    vi.spyOn(inventoryService, 'listLowStockVariants').mockResolvedValue({
      data: LOW_STOCK_ITEMS,
      pagination: { page: 1, limit: 20, total: 2, totalPages: 1, hasNext: false, hasPrev: false },
    });
    const txSpy = vi.spyOn(inventoryService, 'listTransactions').mockResolvedValue({
      data: SAMPLE_TX,
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
    });
    vi.spyOn(catalogService, 'listProducts').mockResolvedValue({
      data: [PROD_1],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
    });

    renderInventoryForUser(ADMIN_USER);
    fireEvent.click(await screen.findByRole('tab', { name: /low stock/i }));

    expect(await screen.findByText('LPK-RUBY')).toBeInTheDocument();
    const productLink = screen.getAllByRole('link', { name: 'Velvet Lipstick' })[0];
    expect(productLink).toHaveAttribute('href', '/products/507f1f77bcf86cd799439011');

    // Click History on LPK-RUBY -> jumps to Transaction History filtered by variantId
    const rubyRow = screen.getByText('LPK-RUBY').closest('tr');
    fireEvent.click(within(rubyRow).getByRole('button', { name: /^history$/i }));

    expect(await screen.findByText('PO-402 supplier delivery')).toBeInTheDocument();
    expect(screen.getByText('+10')).toBeInTheDocument();
    expect(txSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ variantId: '507f1f77bcf86cd799439021', page: 1 }),
      expect.anything()
    );

    // No edit or delete controls on append-only ledger
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();

    // Invalid Variant ID rejected before calling API
    const variantInput = screen.getByLabelText(/variant id/i);
    const prevCalls = txSpy.mock.calls.length;
    fireEvent.change(variantInput, { target: { value: 'not-an-id' } });
    fireEvent.click(screen.getByRole('button', { name: /^filter$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/24-character hex/i);
    expect(txSpy).toHaveBeenCalledTimes(prevCalls);

    // Valid transaction type filter calls backend
    fireEvent.change(variantInput, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(/transaction type/i), { target: { value: 'RESTOCK' } });
    fireEvent.click(screen.getByRole('button', { name: /^filter$/i }));
    await waitFor(() =>
      expect(txSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'RESTOCK', page: 1 }),
        expect.anything()
      )
    );
  });

  it('shows read-only inventory monitoring for STAFF without Adjust Stock buttons and handles HTTP 403 safely', async () => {
    vi.spyOn(inventoryService, 'listLowStockVariants').mockResolvedValueOnce({
      data: [],
      pagination: { page: 1, limit: 1, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
    }).mockRejectedValueOnce(new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' }));
    vi.spyOn(inventoryService, 'listTransactions').mockResolvedValue({
      data: SAMPLE_TX,
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
    });
    vi.spyOn(catalogService, 'listProducts').mockResolvedValue({
      data: [
        {
          id: PROD_1.id,
          name: PROD_1.name,
          slug: PROD_1.slug,
          variants: [
            {
              id: '507f1f77bcf86cd799439021',
              sku: 'LPK-RUBY',
              label: 'Ruby',
              optionValues: { Shade: 'Ruby' },
              availableQuantity: 4,
              inStock: true,
            },
          ],
        },
      ],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
    });

    renderInventoryForUser(STAFF_USER);
    expect(await screen.findByText('LPK-RUBY')).toBeInTheDocument();
    expect(screen.getByText(/read-only view/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /adjust stock/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /low stock/i }));
    expect(await screen.findByText(/access restricted/i)).toBeInTheDocument();
  });
});
