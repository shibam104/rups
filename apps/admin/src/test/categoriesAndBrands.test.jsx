import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { adminRouteDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as catalogService from '../features/catalog/catalogService.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';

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

const SAMPLE_CATEGORIES = [
  { id: 'c1', name: 'Makeup', slug: 'makeup', description: 'Color cosmetics', parentId: null, sortOrder: 0, isActive: true },
  { id: 'c2', name: 'Lips', slug: 'lips', description: null, parentId: 'c1', sortOrder: 1, isActive: true },
  { id: 'c3', name: 'Liquid Matte', slug: 'liquid-matte', description: null, parentId: 'c2', sortOrder: 2, isActive: true },
  { id: 'c4', name: 'Seasonal', slug: 'seasonal', description: null, parentId: null, sortOrder: 3, isActive: false },
];

const SAMPLE_BRANDS = [
  { id: 'b1', name: 'Aura Cosmetics', slug: 'aura-cosmetics', description: 'Luxury lip & skin', isActive: true },
  { id: 'b2', name: 'Velvet House', slug: 'velvet-house', description: null, isActive: false },
];

describe('Categories & Brands management (Phase 5C)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('displays category hierarchy, excludes self/descendants from parent selector, prevents duplicate submits, and surfaces delete conflicts', async () => {
    vi.spyOn(catalogService, 'listCategories').mockResolvedValue({ data: SAMPLE_CATEGORIES });
    const createSpy = vi.spyOn(catalogService, 'createCategory').mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve({ data: { id: 'c5' } }), 50))
    );
    const deleteSpy = vi
      .spyOn(catalogService, 'deleteCategory')
      .mockRejectedValueOnce(
        new ApiError('Cannot delete a category that still has child categories', {
          status: 409,
          code: 'CATEGORY_HAS_CHILDREN',
        })
      );

    renderAt('/categories', ADMIN_USER);
    expect(await screen.findByText('Liquid Matte')).toBeInTheDocument();

    // Open Edit for "Makeup" (c1): self (Makeup) and descendants (Lips, Liquid Matte) must NOT appear as parent options
    const makeupCell = screen.getAllByText('Makeup').find((el) => el.tagName === 'P');
    const makeupRow = makeupCell.closest('tr');
    fireEvent.click(within(makeupRow).getByRole('button', { name: /^edit$/i }));
    const dialog = await screen.findByRole('dialog', { name: /edit category/i });
    const parentSelect = within(dialog).getByLabelText(/parent category/i);
    const optionTexts = Array.from(parentSelect.querySelectorAll('option')).map((o) => o.textContent);
    expect(optionTexts.some((t) => /Makeup/.test(t))).toBe(false);
    expect(optionTexts.some((t) => /Lips/.test(t))).toBe(false);
    expect(optionTexts.some((t) => /Liquid Matte/.test(t))).toBe(false);
    expect(optionTexts.some((t) => /Seasonal \(Inactive\)/.test(t))).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));

    // Create validation + duplicate submit guard
    fireEvent.click(screen.getByRole('button', { name: /new category/i }));
    const createDialog = await screen.findByRole('dialog', { name: /create category/i });
    fireEvent.click(within(createDialog).getByRole('button', { name: /create category/i }));
    expect(await within(createDialog).findByText(/name must be between/i)).toBeInTheDocument();

    fireEvent.change(within(createDialog).getByLabelText(/category name/i), {
      target: { value: 'Eyes' },
    });
    const submitBtn = within(createDialog).getByRole('button', { name: /create category/i });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Eyes', slug: 'eyes', parentId: null, isActive: true })
    );

    // Delete conflict error stays clearly displayed inside confirm dialog
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /create category/i })).not.toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: /delete makeup/i }));
    const confirmDialog = await screen.findByRole('dialog', { name: /delete category/i });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /^delete$/i }));
    expect(await within(confirmDialog).findByRole('alert')).toHaveTextContent(
      /still has child categories/i
    );
    expect(deleteSpy).toHaveBeenCalledWith('c1');
  });

  it('hides category mutations for STAFF and handles HTTP 403 safely', async () => {
    const listSpy = vi
      .spyOn(catalogService, 'listCategories')
      .mockResolvedValueOnce({ data: SAMPLE_CATEGORIES.filter((c) => c.isActive) });

    renderAt('/categories', STAFF_USER);
    expect((await screen.findAllByText('Makeup')).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/read-only view/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new category/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^edit$/i })).not.toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({ isAdmin: false }),
      expect.anything()
    );
  });

  it('renders HTTP 403 access restricted error cleanly on Categories', async () => {
    vi.spyOn(catalogService, 'listCategories').mockRejectedValueOnce(
      new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' })
    );
    renderAt('/categories', ADMIN_USER);
    expect(await screen.findByText(/access restricted/i)).toBeInTheDocument();
  });

  it('supports Brand listing, pagination, creation validation, lifecycle confirmation, and dependency error display', async () => {
    const listSpy = vi.spyOn(catalogService, 'listBrands').mockResolvedValue({
      data: SAMPLE_BRANDS,
      pagination: { page: 1, limit: 20, total: 25, totalPages: 2, hasNext: true, hasPrev: false },
    });
    const updateSpy = vi
      .spyOn(catalogService, 'updateBrand')
      .mockRejectedValueOnce(
        new ApiError('Cannot deactivate a brand while active products reference it', {
          status: 409,
          code: 'BRAND_HAS_ACTIVE_PRODUCTS',
        })
      );
    const createSpy = vi.spyOn(catalogService, 'createBrand').mockResolvedValueOnce({
      data: { id: 'b3' },
    });

    renderAt('/brands', ADMIN_USER);
    expect(await screen.findByText('Aura Cosmetics')).toBeInTheDocument();
    expect(screen.getByText(/page 1 of 2/i)).toBeInTheDocument();

    // Next page calls backend with page=2
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, isAdmin: true }),
        expect.anything()
      )
    );

    // Create validation and submit
    fireEvent.click(screen.getByRole('button', { name: /new brand/i }));
    const createDialog = await screen.findByRole('dialog', { name: /create brand/i });
    fireEvent.change(within(createDialog).getByLabelText(/brand name/i), {
      target: { value: 'Botanica' },
    });
    fireEvent.click(within(createDialog).getByRole('button', { name: /create brand/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Botanica', slug: 'botanica', isActive: true })
    );

    // Deactivate dependency conflict displays inside ConfirmDialog
    const auraRow = screen.getByText('Aura Cosmetics').closest('tr');
    fireEvent.click(within(auraRow).getByRole('button', { name: /deactivate/i }));
    const confirmDialog = await screen.findByRole('dialog', { name: /deactivate brand/i });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /deactivate/i }));
    expect(await within(confirmDialog).findByRole('alert')).toHaveTextContent(
      /active products reference it/i
    );
    expect(updateSpy).toHaveBeenCalledWith('b1', { isActive: false });
  });

  it('hides Brand mutation controls for STAFF', async () => {
    vi.spyOn(catalogService, 'listBrands').mockResolvedValueOnce({
      data: [SAMPLE_BRANDS[0]],
    });

    renderAt('/brands', STAFF_USER);
    expect(await screen.findByText('Aura Cosmetics')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new brand/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^edit$/i })).not.toBeInTheDocument();
  });
});
