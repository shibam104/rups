import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { adminRouteDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as catalogService from '../features/catalog/catalogService.js';
import * as mediaService from '../features/media/mediaService.js';
import { MediaPickerDialog } from '../features/media/MediaPickerDialog.jsx';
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

const makeAsset = (id, purpose, overrides = {}) => ({
  id,
  publicId: `dev/${purpose}/${id}`,
  url: `https://res.cloudinary.com/demo/image/upload/v1/dev/${purpose}/${id}.webp`,
  purpose,
  environment: 'dev',
  format: 'webp',
  width: 600,
  height: 600,
  bytes: 25000,
  status: 'AVAILABLE',
  deleteNeedsManualReview: false,
  deleteLastOutcomeAmbiguous: false,
  createdAt: '2026-12-28T09:00:00.000Z',
  ...overrides,
});

describe('Catalog Media Picker Integration (Phase 6B.3.6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('filters by category purpose, blocks ineligible assets, closes nested Escape cleanly, and submits strict category image payload', async () => {
    const catAvail = makeAsset('cat-ok', 'categories');
    const catDeleting = makeAsset('cat-del', 'categories', { status: 'DELETING' });
    const catReview = makeAsset('cat-rev', 'categories', { deleteNeedsManualReview: true });
    const wrongPurpose = makeAsset('prod-wrong', 'products');

    vi.spyOn(catalogService, 'listCategories').mockResolvedValue({
      data: [
        {
          id: 'c1',
          name: 'Skincare',
          slug: 'skincare',
          parentId: null,
          sortOrder: 0,
          isActive: true,
          image: null,
        },
      ],
    });
    const listMediaSpy = vi.spyOn(mediaService, 'listMedia').mockResolvedValue({
      data: [catAvail, catDeleting, catReview, wrongPurpose],
      pagination: { page: 1, limit: 12, total: 4, totalPages: 1, hasNext: false, hasPrev: false },
    });
    const updateCatSpy = vi
      .spyOn(catalogService, 'updateCategory')
      .mockRejectedValueOnce(
        new ApiError('Media asset is currently being deleted', {
          status: 409,
          code: 'MEDIA_ASSET_DELETING',
        })
      )
      .mockResolvedValueOnce({ data: { id: 'c1' } });

    renderAt('/categories', ADMIN_USER);
    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    const catDialog = await screen.findByRole('dialog', { name: /edit category/i });

    // Open picker -> calls GET /admin/media scoped to purpose=categories
    fireEvent.click(within(catDialog).getByRole('button', { name: /browse media library/i }));
    const picker = await screen.findByRole('dialog', { name: /select category image/i });
    await waitFor(() =>
      expect(listMediaSpy).toHaveBeenCalledWith(
        expect.objectContaining({ purpose: 'categories', page: 1 }),
        expect.anything()
      )
    );

    // Ineligible assets are disabled with clear labels
    expect(
      await within(picker).findByRole('button', { name: /dev\/categories\/cat-del unavailable/i })
    ).toBeDisabled();
    expect(
      within(picker).getByRole('button', { name: /dev\/categories\/cat-rev unavailable/i })
    ).toBeDisabled();
    expect(
      within(picker).getByRole('button', { name: /dev\/products\/prod-wrong unavailable/i })
    ).toBeDisabled();

    // Escape closes ONLY picker, leaving Edit Category open!
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /select category image/i })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('dialog', { name: /edit category/i })).toBeInTheDocument();

    // Re-open, select eligible asset, preview appears, confirm selection
    fireEvent.click(within(catDialog).getByRole('button', { name: /browse media library/i }));
    const picker2 = await screen.findByRole('dialog', { name: /select category image/i });
    fireEvent.click(await within(picker2).findByRole('button', { name: /^select dev\/categories\/cat-ok$/i }));
    expect(within(picker2).getByText(/selected \(1\)/i)).toBeInTheDocument();
    fireEvent.click(within(picker2).getByRole('button', { name: /use selected image/i }));

    // Preview shown in Edit Category, Save surfaces 409 error first, then succeeds with strict { url, publicId }
    expect(within(catDialog).getByText('dev/categories/cat-ok')).toBeInTheDocument();
    fireEvent.click(within(catDialog).getByRole('button', { name: /save changes/i }));
    expect(await within(catDialog).findByRole('alert')).toHaveTextContent(/being deleted/i);

    fireEvent.click(within(catDialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateCatSpy).toHaveBeenCalledTimes(2));
    expect(updateCatSpy).toHaveBeenLastCalledWith(
      'c1',
      expect.objectContaining({
        image: { url: catAvail.url, publicId: catAvail.publicId },
      })
    );
  });

  it('filters by brand purpose and submits strict brand logo payload', async () => {
    const brandLogo = makeAsset('br-1', 'brands');
    vi.spyOn(catalogService, 'listBrands').mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
    });
    const listMediaSpy = vi.spyOn(mediaService, 'listMedia').mockResolvedValue({
      data: [brandLogo],
      pagination: { page: 1, limit: 12, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
    });
    const createBrandSpy = vi.spyOn(catalogService, 'createBrand').mockResolvedValueOnce({
      data: { id: 'b-new' },
    });

    renderAt('/brands', ADMIN_USER);
    fireEvent.click(await screen.findByRole('button', { name: /new brand/i }));
    const brandDialog = await screen.findByRole('dialog', { name: /create brand/i });
    fireEvent.change(within(brandDialog).getByLabelText(/brand name/i), {
      target: { value: 'Velour' },
    });

    fireEvent.click(within(brandDialog).getByRole('button', { name: /browse media library/i }));
    const picker = await screen.findByRole('dialog', { name: /select brand logo/i });
    await waitFor(() =>
      expect(listMediaSpy).toHaveBeenCalledWith(
        expect.objectContaining({ purpose: 'brands' }),
        expect.anything()
      )
    );
    fireEvent.click(await within(picker).findByRole('button', { name: /^select dev\/brands\/br-1$/i }));
    fireEvent.click(within(picker).getByRole('button', { name: /use selected image/i }));

    fireEvent.click(within(brandDialog).getByRole('button', { name: /create brand/i }));
    await waitFor(() => expect(createBrandSpy).toHaveBeenCalledTimes(1));
    expect(createBrandSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Velour',
        slug: 'velour',
        logo: { url: brandLogo.url, publicId: brandLogo.publicId },
      })
    );
  });

  it('supports multi-image picking, duplicate blocking, ordering, primary selection, and removal on Product and Variant forms', async () => {
    const pImg1 = makeAsset('p-1', 'products');
    const pImg2 = makeAsset('p-2', 'products');

    const product = {
      id: 'p1',
      name: 'Velvet Lip',
      slug: 'velvet-lip',
      description: 'Matte lip color',
      categoryId: 'c1',
      brandId: 'b1',
      hasVariants: true,
      optionNames: ['Shade'],
      defaultVariantId: 'v1',
      images: [],
      attributes: {},
      taxClass: 'DEFAULT',
      isActive: true,
      isArchived: false,
      variants: [
        {
          id: 'v1',
          productId: 'p1',
          sku: 'VL-01',
          label: 'Ruby',
          optionValues: { Shade: 'Ruby' },
          pricePaise: 59900,
          mrpPaise: null,
          images: [],
          stockQuantity: 10,
          reservedQuantity: 0,
          availableQuantity: 10,
          lowStockThreshold: 2,
          isActive: true,
          isArchived: false,
        },
      ],
    };

    vi.spyOn(catalogService, 'listCategories').mockResolvedValue({
      data: [{ id: 'c1', name: 'Lips', slug: 'lips', parentId: null, sortOrder: 0, isActive: true }],
    });
    vi.spyOn(catalogService, 'listBrands').mockResolvedValue({
      data: [{ id: 'b1', name: 'Aura', slug: 'aura', isActive: true }],
    });
    vi.spyOn(catalogService, 'getProductDetail').mockResolvedValue({ data: product });
    const listMediaSpy = vi.spyOn(mediaService, 'listMedia').mockResolvedValue({
      data: [pImg1, pImg2],
      pagination: { page: 1, limit: 12, total: 2, totalPages: 1, hasNext: false, hasPrev: false },
    });
    const updateProductSpy = vi.spyOn(catalogService, 'updateProduct').mockResolvedValueOnce({
      data: product,
    });
    const addVariantSpy = vi.spyOn(catalogService, 'addVariant').mockResolvedValueOnce({
      data: { id: 'v2' },
    });

    renderAt('/products/p1', ADMIN_USER);
    fireEvent.click(await screen.findByRole('button', { name: /edit product/i }));
    const prodDialog = await screen.findByRole('dialog', { name: /edit product/i });

    // Pick 2 images for product
    fireEvent.click(within(prodDialog).getByRole('button', { name: /browse media library/i }));
    const picker = await screen.findByRole('dialog', { name: /select product images/i });
    await waitFor(() =>
      expect(listMediaSpy).toHaveBeenCalledWith(
        expect.objectContaining({ purpose: 'products' }),
        expect.anything()
      )
    );
    fireEvent.click(await within(picker).findByRole('button', { name: /^select dev\/products\/p-1$/i }));
    fireEvent.click(within(picker).getByRole('button', { name: /^select dev\/products\/p-2$/i }));
    fireEvent.click(within(picker).getByRole('button', { name: /attach selected \(2\)/i }));

    // Re-open picker: both attached assets must be blocked as duplicates
    fireEvent.click(within(prodDialog).getByRole('button', { name: /browse media library/i }));
    const dupPicker = await screen.findByRole('dialog', { name: /select product images/i });
    expect(
      await within(dupPicker).findByRole('button', { name: /dev\/products\/p-1 unavailable: already attached/i })
    ).toBeDisabled();
    fireEvent.click(within(dupPicker).getByRole('button', { name: /cancel/i }));

    // Move second image up & mark primary, then save product
    fireEvent.click(within(prodDialog).getByRole('button', { name: /move dev\/products\/p-2 up/i }));
    fireEvent.click(
      within(prodDialog).getByRole('button', { name: /set dev\/products\/p-2 as primary/i })
    );
    fireEvent.click(within(prodDialog).getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateProductSpy).toHaveBeenCalledTimes(1));
    expect(updateProductSpy.mock.calls[0][1].images).toEqual([
      { url: pImg2.url, publicId: pImg2.publicId, isPrimary: true, sortOrder: 0 },
      { url: pImg1.url, publicId: pImg1.publicId, isPrimary: false, sortOrder: 1 },
    ]);

    // Add variant with picked image
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /edit product/i })).not.toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: /add variant/i }));
    const varDialog = await screen.findByRole('dialog', { name: /add product variant/i });
    fireEvent.change(within(varDialog).getByLabelText(/^sku/i), { target: { value: 'VL-02' } });
    fireEvent.change(within(varDialog).getByLabelText(/display label/i), {
      target: { value: 'Rose' },
    });
    fireEvent.change(within(varDialog).getByLabelText(/^shade/i), { target: { value: 'Rose' } });
    fireEvent.change(within(varDialog).getByLabelText(/selling price \(inr\)/i), {
      target: { value: '649.00' },
    });
    fireEvent.click(within(varDialog).getByRole('button', { name: /browse media library/i }));
    const varPicker = await screen.findByRole('dialog', { name: /select variant images/i });
    fireEvent.click(await within(varPicker).findByRole('button', { name: /^select dev\/products\/p-1$/i }));
    fireEvent.click(within(varPicker).getByRole('button', { name: /attach selected \(1\)/i }));

    fireEvent.click(within(varDialog).getByRole('button', { name: /add variant/i }));
    await waitFor(() => expect(addVariantSpy).toHaveBeenCalledTimes(1));
    expect(addVariantSpy.mock.calls[0][1].images).toEqual([
      { url: pImg1.url, publicId: pImg1.publicId, isPrimary: true, sortOrder: 0 },
    ]);
  });

  it('blocks STAFF inside MediaPickerDialog without calling listMedia', async () => {
    const listMediaSpy = vi.spyOn(mediaService, 'listMedia');
    vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(async () => {
      setAccessToken('jwt-token');
      return { status: 'authenticated', accessToken: 'jwt-token', user: STAFF_USER, error: null };
    });
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValueOnce({ data: STAFF_USER });

    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <MediaPickerDialog
              open
              purpose="products"
              onSelect={() => {}}
              onClose={() => {}}
            />
          ),
        },
      ],
      { initialEntries: ['/'] }
    );

    render(
      <AdminAuthProvider autoRestore>
        <RouterProvider router={router} />
      </AdminAuthProvider>
    );

    expect(await screen.findByText(/access restricted/i)).toBeInTheDocument();
    expect(listMediaSpy).not.toHaveBeenCalled();
  });
});
