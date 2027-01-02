import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

const CATEGORIES = [
  { id: 'c1', name: 'Lips', slug: 'lips', parentId: null, sortOrder: 0, isActive: true },
];
const BRANDS = [
  { id: 'b1', name: 'Aura', slug: 'aura', isActive: true },
];

const MULTI_VARIANT_PRODUCT = {
  id: 'p1',
  name: 'Velvet Matte Lipstick',
  slug: 'velvet-matte-lipstick',
  description: 'Rich pigment lipstick',
  categoryId: 'c1',
  brandId: 'b1',
  hasVariants: true,
  optionNames: ['Shade'],
  defaultVariantId: 'v1',
  images: [],
  attributes: { finish: 'Matte' },
  taxClass: 'DEFAULT',
  isActive: true,
  isArchived: false,
  variants: [
    {
      id: 'v1',
      productId: 'p1',
      sku: 'LPK-RUBY',
      label: 'Ruby Red',
      optionValues: { Shade: 'Ruby' },
      swatchHex: '#9C4A52',
      pricePaise: 59900,
      mrpPaise: 69900,
      images: [],
      stockQuantity: 12,
      reservedQuantity: 2,
      availableQuantity: 10,
      lowStockThreshold: 5,
      isActive: true,
      isArchived: false,
    },
    {
      id: 'v2',
      productId: 'p1',
      sku: 'LPK-ROSE',
      label: 'Dusty Rose',
      optionValues: { Shade: 'Rose' },
      swatchHex: '#B86B77',
      pricePaise: 64900,
      mrpPaise: null,
      images: [],
      stockQuantity: 8,
      reservedQuantity: 0,
      availableQuantity: 8,
      lowStockThreshold: 4,
      isActive: true,
      isArchived: false,
    },
  ],
};

const SINGLE_VARIANT_PRODUCT = {
  ...MULTI_VARIANT_PRODUCT,
  id: 'p2',
  name: 'Glow Serum',
  slug: 'glow-serum',
  hasVariants: false,
  optionNames: [],
  defaultVariantId: 'v-single',
  variants: [
    {
      id: 'v-single',
      productId: 'p2',
      sku: 'SRM-30ML',
      label: 'Default',
      optionValues: {},
      swatchHex: null,
      pricePaise: 89900,
      mrpPaise: 99900,
      images: [],
      stockQuantity: 5,
      reservedQuantity: 1,
      availableQuantity: 4,
      lowStockThreshold: 5,
      isActive: true,
      isArchived: false,
    },
  ],
};

describe('Products & Variants management (Phase 5C)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists products, ignores stale search responses, creates product with INR→paise conversion, and omits stock/reserved fields', async () => {
    vi.spyOn(catalogService, 'listCategories').mockResolvedValue({ data: CATEGORIES });
    vi.spyOn(catalogService, 'listBrands').mockResolvedValue({ data: BRANDS });

    let resolveFirst;
    const listProductsSpy = vi
      .spyOn(catalogService, 'listProducts')
      .mockImplementationOnce(() =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
      )
      .mockResolvedValue({
        data: [MULTI_VARIANT_PRODUCT],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      });

    const createSpy = vi
      .spyOn(catalogService, 'createProduct')
      .mockRejectedValueOnce(
        new ApiError('A product with this slug already exists', {
          status: 409,
          code: 'DUPLICATE_SLUG',
        })
      )
      .mockResolvedValueOnce({ data: { id: 'p-new' } });

    renderAt('/products', ADMIN_USER);

    // Wait for auth restoration and Products page to mount, then trigger newer search BEFORE first response resolves
    const searchInput = await screen.findByLabelText(/^search$/i);
    fireEvent.change(searchInput, { target: { value: 'Velvet' } });

    expect(await screen.findByText('Velvet Matte Lipstick')).toBeInTheDocument();

    // Now resolve the earlier stale request with bogus product — must NOT overwrite newer list
    await act(async () => {
      resolveFirst({
        data: [{ ...SINGLE_VARIANT_PRODUCT, name: 'STALE OLD PRODUCT' }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      });
    });
    expect(screen.queryByText('STALE OLD PRODUCT')).not.toBeInTheDocument();
    expect(screen.getByText('Velvet Matte Lipstick')).toBeInTheDocument();
    expect(listProductsSpy).toHaveBeenCalledTimes(2);

    // Open Create Product modal and confirm NO editable stock/reserved inputs exist
    fireEvent.click(screen.getByRole('button', { name: /new product/i }));
    const dialog = await screen.findByRole('dialog', { name: /create product/i });
    expect(within(dialog).queryByLabelText(/stock quantity/i)).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/reserved quantity/i)).not.toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText(/product name/i), {
      target: { value: 'Hydra Lip Oil' },
    });
    fireEvent.change(within(dialog).getByLabelText(/description/i), {
      target: { value: 'Glossy nourishing lip oil' },
    });
    fireEvent.focus(within(dialog).getByRole('combobox', { name: /category/i }));
    fireEvent.click(await within(dialog).findByRole('option', { name: /lips/i }));
    fireEvent.change(within(dialog).getByLabelText(/^brand$/i), { target: { value: 'b1' } });
    fireEvent.change(within(dialog).getByLabelText(/^sku/i), { target: { value: 'oil-01' } });
    fireEvent.change(within(dialog).getByLabelText(/selling price \(inr\)/i), {
      target: { value: '499.50' },
    });
    fireEvent.change(within(dialog).getByLabelText(/mrp \(inr/i), {
      target: { value: '450.00' },
    });

    // MRP < Selling price must fail client validation
    fireEvent.click(within(dialog).getByRole('button', { name: /create product/i }));
    expect(
      await within(dialog).findByText(/mrp must be greater than or equal/i)
    ).toBeInTheDocument();

    // Fix MRP, hit duplicate slug error from backend, then retry cleanly
    fireEvent.change(within(dialog).getByLabelText(/mrp \(inr/i), {
      target: { value: '599.00' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /create product/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/slug already exists/i);

    fireEvent.change(within(dialog).getByLabelText(/^slug/i), {
      target: { value: 'hydra-lip-oil-v2' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /create product/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(2));

    const sentPayload = createSpy.mock.calls[1][0];
    expect(sentPayload.variants[0]).toMatchObject({
      sku: 'OIL-01',
      pricePaise: 49950,
      mrpPaise: 59900,
    });
    expect('stockQuantity' in sentPayload.variants[0]).toBe(false);
    expect('reservedQuantity' in sentPayload.variants[0]).toBe(false);
  });

  it('manages variants on ProductDetailPage: INR→paise, duplicate option check, no stock editing, and Set Default', async () => {
    vi.spyOn(catalogService, 'listCategories').mockResolvedValue({ data: CATEGORIES });
    vi.spyOn(catalogService, 'listBrands').mockResolvedValue({ data: BRANDS });
    vi.spyOn(catalogService, 'getProductDetail').mockResolvedValue({ data: MULTI_VARIANT_PRODUCT });
    const addVariantSpy = vi.spyOn(catalogService, 'addVariant').mockResolvedValueOnce({
      data: { id: 'v3' },
    });
    const updateProductSpy = vi.spyOn(catalogService, 'updateProduct').mockResolvedValueOnce({
      data: { ...MULTI_VARIANT_PRODUCT, defaultVariantId: 'v2' },
    });

    renderAt('/products/p1', ADMIN_USER);
    expect(await screen.findByRole('heading', { name: /velvet matte lipstick/i })).toBeInTheDocument();
    expect(screen.getByText('₹599.00')).toBeInTheDocument();

    // Set Default on second variant
    const roseRow = screen.getByText('Dusty Rose').closest('tr');
    fireEvent.click(within(roseRow).getByRole('button', { name: /set default/i }));
    await waitFor(() =>
      expect(updateProductSpy).toHaveBeenCalledWith('p1', { defaultVariantId: 'v2' })
    );

    // Add Variant dialog: confirm NO stock/reserved inputs exist
    fireEvent.click(screen.getByRole('button', { name: /add variant/i }));
    const dialog = await screen.findByRole('dialog', { name: /add product variant/i });
    expect(within(dialog).queryByLabelText(/stock quantity/i)).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/reserved quantity/i)).not.toBeInTheDocument();

    // Duplicate option combination blocked cleanly
    fireEvent.change(within(dialog).getByLabelText(/^sku/i), { target: { value: 'LPK-DUP' } });
    fireEvent.change(within(dialog).getByLabelText(/display label/i), { target: { value: 'Ruby Copy' } });
    fireEvent.change(within(dialog).getByLabelText(/^shade/i), { target: { value: 'ruby' } });
    fireEvent.change(within(dialog).getByLabelText(/selling price \(inr\)/i), { target: { value: '599.00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /add variant/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /already exists on sku lpk-ruby/i
    );

    // Valid new variant submits exact integer paise without stock fields
    fireEvent.change(within(dialog).getByLabelText(/^shade/i), { target: { value: 'Plum' } });
    fireEvent.change(within(dialog).getByLabelText(/selling price \(inr\)/i), { target: { value: '625.75' } });
    fireEvent.change(within(dialog).getByLabelText(/mrp \(inr/i), { target: { value: '750.00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /add variant/i }));
    await waitFor(() => expect(addVariantSpy).toHaveBeenCalledTimes(1));

    const payload = addVariantSpy.mock.calls[0][1];
    expect(payload).toMatchObject({
      sku: 'LPK-DUP',
      optionValues: { Shade: 'Plum' },
      pricePaise: 62575,
      mrpPaise: 75000,
    });
    expect('stockQuantity' in payload).toBe(false);
    expect('reservedQuantity' in payload).toBe(false);
  });

  it('disables Add Variant on single-variant products for ADMIN', async () => {
    vi.spyOn(catalogService, 'listCategories').mockResolvedValue({ data: CATEGORIES });
    vi.spyOn(catalogService, 'listBrands').mockResolvedValue({ data: BRANDS });
    vi.spyOn(catalogService, 'getProductDetail').mockResolvedValue({ data: SINGLE_VARIANT_PRODUCT });

    renderAt('/products/p2', ADMIN_USER);
    expect(await screen.findByRole('heading', { name: /glow serum/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add variant/i })).toBeDisabled();
    expect(screen.getByText(/support one variant only/i)).toBeInTheDocument();
  });

  it('shows read-only product & variant view for STAFF using public slug endpoint without mutation controls', async () => {
    const detailSpy = vi.spyOn(catalogService, 'getProductDetail').mockResolvedValueOnce({
      data: {
        id: 'p1',
        name: 'Velvet Matte Lipstick',
        slug: 'velvet-matte-lipstick',
        description: 'Rich pigment lipstick',
        category: { id: 'c1', name: 'Lips', slug: 'lips' },
        brand: { id: 'b1', name: 'Aura', slug: 'aura' },
        hasVariants: true,
        optionNames: ['Shade'],
        defaultVariantId: 'v1',
        images: [],
        attributes: {},
        variants: [
          {
            id: 'v1',
            sku: 'LPK-RUBY',
            label: 'Ruby Red',
            optionValues: { Shade: 'Ruby' },
            swatchHex: '#9C4A52',
            pricePaise: 59900,
            mrpPaise: 69900,
            images: [],
            availableQuantity: 10,
            inStock: true,
          },
        ],
      },
    });

    renderAt('/products/velvet-matte-lipstick', STAFF_USER);
    expect(await screen.findByRole('heading', { name: /velvet matte lipstick/i })).toBeInTheDocument();
    expect(screen.getByText(/read-only view/i)).toBeInTheDocument();
    expect(screen.getByText('10 available')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit product/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add variant/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /set default/i })).not.toBeInTheDocument();
    expect(detailSpy).toHaveBeenCalledWith(
      { isAdmin: false, identifier: 'velvet-matte-lipstick' },
      expect.anything()
    );
  });
});
