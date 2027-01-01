import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { adminRouteDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as mediaService from '../features/media/mediaService.js';
import * as settingsService from '../features/settings/settingsService.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';
import {
  MAX_IMAGE_BYTES,
  formatMediaDeleteError,
  getAssetSelectionBlockReason,
  validateMediaFileClient,
  validatePublicIdClient,
} from '../features/media/mediaConstants.js';
import {
  diffSettings,
  formatTaxRatePercent,
  validateSettingsDraft,
} from '../features/settings/settingsConstants.js';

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

const SAMPLE_SETTINGS = {
  _id: 'default',
  onlineReservationTtlMinutes: 15,
  pickupReservationTtlHours: 24,
  taxMode: 'NONE',
  taxLabel: 'Tax',
  defaultTaxRateBps: 0,
  maxActiveGuestPickupOrders: 2,
  maxActiveCustomerPickupOrders: 2,
  updatedBy: 'admin-1',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

const ASSET_AVAIL = {
  id: 'm1',
  publicId: 'dev/products/u1',
  url: 'https://res.cloudinary.com/demo/image/upload/v1/dev/products/u1.webp',
  purpose: 'products',
  environment: 'dev',
  format: 'webp',
  width: 800,
  height: 800,
  bytes: 42000,
  status: 'AVAILABLE',
  deleteNeedsManualReview: false,
  deleteAttemptCount: 0,
  deleteLastOutcomeAmbiguous: false,
  deleteLastErrorCode: null,
  createdAt: '2026-12-28T09:00:00.000Z',
  updatedAt: '2026-12-28T09:00:00.000Z',
};

const ASSET_DELETING = {
  id: 'm2',
  publicId: 'dev/brands/b-del',
  url: 'https://res.cloudinary.com/demo/image/upload/v1/dev/brands/b-del.png',
  purpose: 'brands',
  environment: 'dev',
  format: 'png',
  width: 500,
  height: 500,
  bytes: 28000,
  status: 'DELETING',
  deleteNeedsManualReview: true,
  deleteAttemptCount: 3,
  deleteLastOutcomeAmbiguous: true,
  deleteLastErrorCode: 'MAX_ATTEMPTS_EXHAUSTED',
  deleteClaimedAt: '2026-12-28T10:00:00.000Z',
  deleteNextRetryAt: null,
  createdAt: '2026-12-27T09:00:00.000Z',
  updatedAt: '2026-12-28T10:00:00.000Z',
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

describe('Admin Media Library & Store Settings (Phase 6B.3.6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates media files, publicIds, attachment eligibility, delete errors, and settings limits strictly', () => {
    const validPng = new File(['pngdata'], 'lip.png', { type: 'image/png' });
    const svg = new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' });
    const gif = new File(['gifdata'], 'anim.gif', { type: 'image/gif' });
    const huge = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], 'huge.jpg', {
      type: 'image/jpeg',
    });

    expect(validateMediaFileClient(validPng)).toBe('');
    expect(validateMediaFileClient(null)).toMatch(/select a jpeg/i);
    expect(validateMediaFileClient(svg)).toMatch(/svg/i);
    expect(validateMediaFileClient(gif)).toMatch(/unsupported/i);
    expect(validateMediaFileClient(huge)).toMatch(/5 mb/i);

    expect(validatePublicIdClient('prod/products/abc')).toBe('');
    expect(validatePublicIdClient('../evil')).toMatch(/invalid/i);
    expect(validatePublicIdClient('/leading')).toMatch(/invalid/i);

    expect(
      getAssetSelectionBlockReason(ASSET_AVAIL, {
        expectedPurpose: 'products',
        existingPublicIds: new Set(),
      })
    ).toBe('');
    expect(
      getAssetSelectionBlockReason(ASSET_AVAIL, { expectedPurpose: 'brands' })
    ).toMatch(/purpose mismatch/i);
    expect(
      getAssetSelectionBlockReason(ASSET_AVAIL, {
        expectedPurpose: 'products',
        existingPublicIds: new Set([ASSET_AVAIL.publicId]),
      })
    ).toMatch(/already attached/i);
    expect(
      getAssetSelectionBlockReason(ASSET_DELETING, { expectedPurpose: 'brands' })
    ).toMatch(/manual review/i);

    expect(
      formatMediaDeleteError(
        new ApiError('in use', {
          status: 409,
          code: 'MEDIA_ASSET_IN_USE',
          details: [{ referencedBy: 'product_variant' }],
        })
      )
    ).toMatch(/product_variant/i);
    expect(
      formatMediaDeleteError(
        new ApiError('ambiguous', { status: 503, code: 'MEDIA_DELETE_AMBIGUOUS' })
      )
    ).toMatch(/ambiguous/i);
    expect(
      formatMediaDeleteError(
        new ApiError('failed', { status: 502, code: 'MEDIA_DELETE_FAILED' })
      )
    ).toMatch(/manual review/i);

    const invalid = validateSettingsDraft({
      onlineReservationTtlMinutes: '3',
      pickupReservationTtlHours: '200',
      taxMode: 'FLAT',
      taxLabel: '   ',
      defaultTaxRateBps: '12000',
      maxActiveGuestPickupOrders: '0',
      maxActiveCustomerPickupOrders: '21',
    });
    expect(Object.keys(invalid.errors)).toEqual([
      'onlineReservationTtlMinutes',
      'pickupReservationTtlHours',
      'taxMode',
      'taxLabel',
      'defaultTaxRateBps',
      'maxActiveGuestPickupOrders',
      'maxActiveCustomerPickupOrders',
    ]);

    expect(
      validateSettingsDraft({ ...SAMPLE_SETTINGS, maxActiveCustomerPickupOrders: '2.5' }).errors
        .maxActiveCustomerPickupOrders
    ).toMatch(/whole number/i);
    expect(
      validateSettingsDraft({ ...SAMPLE_SETTINGS, maxActiveCustomerPickupOrders: '' }).errors
        .maxActiveCustomerPickupOrders
    ).toMatch(/whole number/i);
    expect(
      validateSettingsDraft({ ...SAMPLE_SETTINGS, maxActiveCustomerPickupOrders: '1' }).payload
        .maxActiveCustomerPickupOrders
    ).toBe(1);
    expect(
      validateSettingsDraft({ ...SAMPLE_SETTINGS, maxActiveCustomerPickupOrders: '20' }).payload
        .maxActiveCustomerPickupOrders
    ).toBe(20);

    expect(formatTaxRatePercent(1800)).toBe('18.00%');
    expect(
      diffSettings(SAMPLE_SETTINGS, { ...SAMPLE_SETTINGS, maxActiveCustomerPickupOrders: 5 })
    ).toEqual([
      {
        key: 'maxActiveCustomerPickupOrders',
        label: 'Maximum Active Customer Pickup Orders',
        before: '2',
        after: '5',
      },
    ]);
  });

  it('loads server-backed Media Library, supports pagination and filters, handles empty/error/retry, and ignores stale responses', async () => {
    let resolveStale;
    const listSpy = vi
      .spyOn(mediaService, 'listMedia')
      // 1. Initial load fails -> verify error & retry
      .mockRejectedValueOnce(new ApiError('API unavailable', { status: 500, code: 'INTERNAL_ERROR' }))
      // 2. Retry succeeds with page 1 of 2
      .mockResolvedValueOnce({
        data: [ASSET_AVAIL, ASSET_DELETING],
        pagination: { page: 1, limit: 20, total: 22, totalPages: 2, hasNext: true, hasPrev: false },
      })
      // 3. Page 2
      .mockResolvedValueOnce({
        data: [{ ...ASSET_AVAIL, id: 'm3', publicId: 'dev/products/p2-item' }],
        pagination: { page: 2, limit: 20, total: 22, totalPages: 2, hasNext: false, hasPrev: true },
      })
      // 4. Slow request for purpose=products (will resolve stale later)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          })
      )
      // 5. Fast newer request for purpose=categories + status=DELETING + needsManualReview=true
      .mockResolvedValueOnce({
        data: [],
        pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
      })
      .mockResolvedValue({
        data: [ASSET_DELETING],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      });

    renderAt('/media', ADMIN_USER);
    expect(await screen.findByText(/media library could not be loaded/i)).toBeInTheDocument();

    // Retry succeeds
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('dev/products/u1')).toBeInTheDocument();
    expect(screen.getByText('dev/brands/b-del')).toBeInTheDocument();
    expect(screen.getByText(/MAX_ATTEMPTS_EXHAUSTED/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /needs review/i })).toBeDisabled();
    expect(screen.queryByText(/deleteToken/i)).not.toBeInTheDocument();

    // Pagination page 2
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(await screen.findByText('dev/products/p2-item')).toBeInTheDocument();
    expect(listSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, limit: 20 }),
      expect.anything()
    );

    // Filter changes trigger slow stale call, then newer fast empty result
    const purposeSelects = screen.getAllByLabelText(/^purpose$/i);
    fireEvent.change(purposeSelects[1], { target: { value: 'products' } });
    fireEvent.change(purposeSelects[1], { target: { value: 'categories' } });
    expect(await screen.findByText(/no media assets match the selected filters/i)).toBeInTheDocument();

    // Stale response resolves after newer result and must NOT overwrite UI
    await act(async () => {
      resolveStale({
        data: [{ ...ASSET_AVAIL, id: 'stale', publicId: 'dev/products/STALE_SHOULD_NOT_SHOW' }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      });
    });
    expect(screen.queryByText('dev/products/STALE_SHOULD_NOT_SHOW')).not.toBeInTheDocument();

    // Status & manual-review filters pass exact backend params
    fireEvent.change(screen.getByLabelText(/^status$/i), { target: { value: 'DELETING' } });
    fireEvent.change(screen.getByLabelText(/manual review/i), { target: { value: 'true' } });
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          purpose: 'categories',
          status: 'DELETING',
          needsManualReview: 'true',
          page: 1,
        }),
        expect.anything()
      )
    );
  });

  it('uploads images to refresh the list, guards duplicate submits, and handles in-use, failed, ambiguous, and confirmed deletes safely', async () => {
    const listSpy = vi
      .spyOn(mediaService, 'listMedia')
      .mockResolvedValueOnce({
        data: [],
        pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
      })
      .mockResolvedValueOnce({
        data: [ASSET_AVAIL],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      })
      .mockResolvedValueOnce({
        data: [{ ...ASSET_AVAIL, status: 'DELETING', deleteLastOutcomeAmbiguous: true }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      })
      .mockResolvedValue({
        data: [],
        pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
      });

    const uploadSpy = vi.spyOn(mediaService, 'uploadMedia').mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                data: {
                  url: ASSET_AVAIL.url,
                  publicId: ASSET_AVAIL.publicId,
                  format: 'webp',
                  width: 800,
                  height: 800,
                  bytes: 42000,
                },
              }),
            40
          )
        )
    );

    const deleteSpy = vi
      .spyOn(mediaService, 'deleteMedia')
      .mockRejectedValueOnce(
        new ApiError('Media asset is in use', {
          status: 409,
          code: 'MEDIA_ASSET_IN_USE',
          details: [{ referencedBy: 'product' }],
        })
      )
      .mockRejectedValueOnce(
        new ApiError('Ambiguous delete', {
          status: 503,
          code: 'MEDIA_DELETE_AMBIGUOUS',
        })
      )
      .mockResolvedValueOnce({ data: { deleted: true, publicId: ASSET_AVAIL.publicId } });

    renderAt('/media', ADMIN_USER);
    expect(await screen.findByText(/no media assets found/i)).toBeInTheDocument();

    // Missing file validation & SVG rejection
    fireEvent.click(screen.getByRole('button', { name: /upload image/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/select a jpeg/i);
    const fileInput = screen.getByLabelText(/select image file/i);
    fireEvent.change(fileInput, {
      target: { files: [new File(['<svg/>'], 'evil.svg', { type: 'image/svg+xml' })] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/svg/i);

    // Upload valid WebP with duplicate-submit guard -> refreshes registry list
    const validFile = new File(['webpbytes'], 'serum.webp', { type: 'image/webp' });
    fireEvent.change(fileInput, { target: { files: [validFile] } });
    const uploadBtn = screen.getByRole('button', { name: /upload image/i });
    fireEvent.click(uploadBtn);
    fireEvent.click(uploadBtn);
    await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('dev/products/u1')).toBeInTheDocument();

    // First delete attempt: 409 in-use keeps error open and does NOT falsely claim success
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    const confirmDialog = await screen.findByRole('dialog', {
      name: /permanently delete media asset/i,
    });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /permanently delete/i }));
    expect(await within(confirmDialog).findByRole('alert')).toHaveTextContent(/referenced by a product/i);
    expect(screen.queryByText(/deleted media asset/i)).not.toBeInTheDocument();

    // Second delete attempt: 503 ambiguous keeps dialog alert open and refreshes list to reflect DELETING
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /permanently delete/i }));
    expect(await within(confirmDialog).findByRole('alert')).toHaveTextContent(/ambiguous/i);
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(/deleted media asset/i)).not.toBeInTheDocument();

    // Manual delete succeeds and refreshes list
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /permanently delete/i }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(4));
    expect(await screen.findByText(/deleted media asset "dev\/products\/u1"/i)).toBeInTheDocument();
  });

  it('blocks STAFF from Media Library and Store Settings without issuing API requests', async () => {
    const listMediaSpy = vi.spyOn(mediaService, 'listMedia');
    const uploadSpy = vi.spyOn(mediaService, 'uploadMedia');
    const deleteSpy = vi.spyOn(mediaService, 'deleteMedia');
    const fetchSettingsSpy = vi.spyOn(settingsService, 'fetchSettings');
    const updateSettingsSpy = vi.spyOn(settingsService, 'updateSettings');

    const { unmount } = renderAt('/media', STAFF_USER);
    expect(await screen.findByText(/access restricted/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /upload image/i })).not.toBeInTheDocument();
    expect(listMediaSpy).not.toHaveBeenCalled();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
    unmount();

    renderAt('/settings', STAFF_USER);
    expect(await screen.findByText(/access restricted/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/maximum active customer pickup orders/i)).not.toBeInTheDocument();
    expect(fetchSettingsSpy).not.toHaveBeenCalled();
    expect(updateSettingsSpy).not.toHaveBeenCalled();
  });

  it('loads, validates, saves only changed maxActiveCustomerPickupOrders, refreshes, and preserves values on network failure', async () => {
    const fetchSpy = vi
      .spyOn(settingsService, 'fetchSettings')
      .mockResolvedValueOnce({ data: SAMPLE_SETTINGS })
      .mockResolvedValueOnce({
        data: { ...SAMPLE_SETTINGS, maxActiveCustomerPickupOrders: 5 },
      })
      .mockRejectedValueOnce(
        new ApiError('Network down', { code: 'NETWORK_ERROR', isNetworkError: true })
      );

    const updateSpy = vi
      .spyOn(settingsService, 'updateSettings')
      .mockRejectedValueOnce(
        new ApiError('Validation failed', { status: 422, code: 'VALIDATION_ERROR' })
      )
      .mockResolvedValueOnce({
        data: { ...SAMPLE_SETTINGS, maxActiveCustomerPickupOrders: 5 },
      });

    renderAt('/settings', ADMIN_USER);
    const customerCapInput = await screen.findByLabelText(/maximum active customer pickup orders/i);
    expect(customerCapInput).toHaveValue('2');
    expect(screen.queryByLabelText(/secret/i)).not.toBeInTheDocument();

    // Unchanged submit does not call PATCH
    fireEvent.click(screen.getByRole('button', { name: /review changes/i }));
    expect(await screen.findByText(/no settings were changed/i)).toBeInTheDocument();
    expect(updateSpy).not.toHaveBeenCalled();

    // Reject out-of-range, decimal, empty
    for (const badVal of ['0', '21', '3.5', '']) {
      fireEvent.change(customerCapInput, { target: { value: badVal } });
      fireEvent.click(screen.getByRole('button', { name: /review changes/i }));
      expect(await screen.findByText(/whole number between 1 and 20|between 1 and 20/i)).toBeInTheDocument();
    }

    // Valid value 5 opens diff dialog with ONLY maxActiveCustomerPickupOrders
    fireEvent.change(customerCapInput, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /review changes/i }));
    const dialog = await screen.findByRole('dialog', { name: /confirm settings update/i });
    expect(within(dialog).getByText('Maximum Active Customer Pickup Orders')).toBeInTheDocument();

    // Failed save (422) does NOT falsely update persisted value or close dialog
    fireEvent.click(within(dialog).getByRole('button', { name: /confirm & save/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/validation failed/i);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Retry succeeds -> sends ONLY changed field and refreshes persisted value
    fireEvent.click(within(dialog).getByRole('button', { name: /confirm & save/i }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(2));
    expect(updateSpy).toHaveBeenLastCalledWith({ maxActiveCustomerPickupOrders: 5 });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText(/maximum active customer pickup orders/i)).toHaveValue('5');

    // Network error on manual refresh preserves existing settings and shows retryable error
    fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));
    expect(await screen.findByText(/showing last loaded values/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/maximum active customer pickup orders/i)).toHaveValue('5');
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('handles HTTP 403 and initial network error on Store Settings without substituting defaults', async () => {
    vi.spyOn(settingsService, 'fetchSettings').mockRejectedValueOnce(
      new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' })
    );
    const { unmount } = renderAt('/settings', ADMIN_USER);
    expect(await screen.findByText(/access restricted/i)).toBeInTheDocument();
    unmount();

    vi.spyOn(settingsService, 'fetchSettings').mockRejectedValueOnce(
      new ApiError('Network unreachable', { code: 'NETWORK_ERROR', isNetworkError: true })
    );
    renderAt('/settings', ADMIN_USER);
    expect(await screen.findByText(/store settings could not be loaded/i)).toBeInTheDocument();
    expect(screen.queryByDisplayValue('2')).not.toBeInTheDocument();
  });
});
