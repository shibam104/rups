# Phase 6B.3.6 — Admin Media Library & Customer Pickup Limit Settings

**Status:** Implemented — Pending Review (do not begin Phase 6B.3.7 until approved)  
**Scope:** Integrate existing backend `GET /api/v1/admin/media` into the admin Media Library and a reusable catalog Media Picker, and expose the existing `maxActiveCustomerPickupOrders` setting in Admin Store Settings. Zero backend modifications, zero new endpoints, zero dependency/lockfile/Node-engine changes, and zero storefront changes.

---

## 1. Existing Backend Contracts Inspected

All frontend code was built directly from the approved Phase 6B.3.5.1 backend implementation:

### Media (`server/src/modules/media/`)
- Routes mounted behind `authenticate` + `requireAdmin`:
  - `GET /api/v1/admin/media` (`validate(listMediaSchema)`):
    - Strict query params: `purpose` (`products | categories | brands`), `status` (`AVAILABLE | DELETING`), `needsManualReview` (`'true' | 'false'`), `page` (int `>= 1`, default `1`), `limit` (int `1..100`, default `20`).
    - **No text search parameter (`q`)** exists on the backend; none was invented.
    - Response envelope: `{ success: true, data: [...], pagination: { page, limit, total, totalPages, hasNext, hasPrev }, meta: { requestId } }`.
    - Returned fields: `id`, `publicId`, `url`, `purpose`, `environment`, `format`, `width`, `height`, `bytes`, `status`, `deleteNeedsManualReview`, `deleteAttemptCount`, `deleteLastOutcomeAmbiguous`, `deleteLastErrorCode`, `deleteClaimedAt`, `deleteLeaseExpiresAt`, `deleteNextRetryAt`, `createdAt`, `updatedAt`.
    - Server-only `deleteToken` and Mongo `_id` are never returned.
  - `POST /api/v1/admin/media/upload`: `multipart/form-data` (`file`, `purpose`), returning `{ url, publicId, format, width, height, bytes }`.
  - `DELETE /api/v1/admin/media`: JSON body `{ publicId }`. Returns `200` on confirmed `'ok'`, `404 MEDIA_NOT_FOUND`, `409 MEDIA_ASSET_IN_USE` (`details: [{ referencedBy }]`), `409 MEDIA_DELETE_IN_PROGRESS`, `409 MEDIA_DELETE_CONFLICT`, `502 MEDIA_DELETE_FAILED`, `503 MEDIA_DELETE_AMBIGUOUS`.
- Attachment validation (`assertAndLockMediaAssets()`): requires `environment === env.cloudinaryEnvPrefix`, `purpose === expectedPurpose`, and `status === 'AVAILABLE'`.
- Catalog image payload schemas (`.strict()`):
  - Category `image`: `{ url, publicId } | null`.
  - Brand `logo`: `{ url, publicId } | null`.
  - Product `images`: up to `15` items of `{ url, publicId, alt?, isPrimary?, sortOrder? }`.
  - Product variant `images`: up to `10` items of `{ url, publicId, alt?, isPrimary?, sortOrder? }`.

### Store Settings (`server/src/modules/settings/` & `server/src/config/env.js`)
- `GET /api/v1/admin/settings` and `PATCH /api/v1/admin/settings` (`authenticate` + `requireAdmin`).
- Verified `maxActiveCustomerPickupOrders`:
  - Env default (`MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS`) & schema default: `2`.
  - Validation: integer `1..20`.
  - `settings.service.js` returns persisted value with fallback `env.MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS` if absent on legacy docs.

---

## 2. Workstream 1 — Admin Media Library & Media Picker

### Media Service & Helpers
- `apps/admin/src/features/media/mediaService.js`:
  - Added `listMedia({ purpose, status, needsManualReview, page, limit }, { signal })` calling `GET /admin/media` strictly with supported params.
  - Preserved `uploadMedia()` and `deleteMedia()`.
- `apps/admin/src/features/media/mediaConstants.js`:
  - Added `MEDIA_STATUSES` (`AVAILABLE`, `DELETING`).
  - Added `getAssetSelectionBlockReason()` / `isAssetSelectableForAttachment()` mirroring backend purpose/status eligibility plus blocking `deleteNeedsManualReview` and already-attached duplicates.
  - Added `formatMediaDeleteError()` preserving distinct lifecycle guidance for `MEDIA_ASSET_IN_USE`, `MEDIA_DELETE_IN_PROGRESS`, `MEDIA_DELETE_CONFLICT`, `MEDIA_DELETE_FAILED` (`502`), `MEDIA_DELETE_AMBIGUOUS` (`503`), and `MEDIA_NOT_FOUND` (`404`) rather than masking `502`/`503` behind the generic 5xx helper.

### Server-Backed Media Library (`apps/admin/src/pages/MediaPage.jsx`)
- Replaced the Session Uploads-only view and removed the outdated missing-endpoint banner.
- Loads paginated environment-scoped records (`limit: 20`) from `GET /api/v1/admin/media`.
- Supports only backend-supported filters: `purpose`, `status`, and `needsManualReview` (`All` / `Needs manual review` / `Normal only`). Resets to page 1 when filters change.
- Uses existing `<Pagination>` component for server-driven page navigation.
- Displays Cloudinary preview thumbnails (with `onError` fallback), `purpose`, `status`, `format`, `Manual Review` and `Ambiguous` badges, `publicId`, dimensions, byte size, `environment`, UTC `createdAt`, and deletion-lifecycle diagnostics (`deleteAttemptCount`, `deleteLastErrorCode`, `deleteClaimedAt`, `deleteNextRetryAt`) when applicable. Never displays `deleteToken`.
- Provides loading skeletons, distinct unfiltered/filtered empty states, error banner, Retry button, and `AbortController` + monotonic `seqRef` stale-response protection.
- **Upload behavior:** Preserves `MediaUploadSection` drag-and-drop, SVG/type/size validation, and duplicate-submit guard. On success, refreshes the registry list (resetting to page 1 if needed) and notes if active filters might hide the newly uploaded asset.
- **Deletion behavior:** Preserves permanent-deletion `ConfirmDialog` and manual `publicId` deletion. Disables card Delete buttons when `status === 'DELETING'` (`Deleting` / `Needs Review`). Never optimistically removes rows or claims success on error: confirmed `200` refreshes the list; `502`, `503`, `409` lifecycle conflicts, and `404` keep the dialog error open with `formatMediaDeleteError()` while refreshing the list behind it so updated `DELETING` / manual-review state is visible. No bulk deletion exists.

### Reusable Media Picker (`apps/admin/src/features/media/MediaPickerDialog.jsx`) & Catalog Integration
- Reusable modal backed by `GET /api/v1/admin/media` (`limit: 12`), locked to the caller's `purpose` (`categories`, `brands`, or `products`).
- Supports `status` and `needsManualReview` filters, pagination, loading/empty/error/retry states, `AbortController` + `seqRef` stale-response protection, selected-asset preview strip before confirming, and internal `isAdmin` guard preventing API requests if mounted for `staff`.
- Disables and labels ineligible assets (`DELETING`, `deleteNeedsManualReview`, purpose mismatch, already attached).
- **Nested dialog stacking fix (`apps/admin/src/components/ui/Dialog.jsx`):** Added a lightweight module-level `openDialogStack` so `Escape`, `Tab`/`Shift+Tab` trapping, and `focusin` containment act exclusively on the topmost open dialog (preventing Escape or focus events in `MediaPickerDialog` from closing or stealing focus back to the parent catalog form dialog). Added `zIndexClass` prop (`z-[60]` for the picker).
- **Catalog screen integrations:**
  - `CategoryFormDialog.jsx`: Single-select picker (`purpose="categories"`), preview, replace, remove, strict `{ url, publicId }` payload.
  - `BrandFormDialog.jsx`: Single-select picker (`purpose="brands"`), preview, replace, remove, strict `{ url, publicId }` payload.
  - `ImageRefListEditor.jsx` (used by `ProductFormDialog.jsx` max `15` and `VariantFormDialog.jsx` max `10`, both `purpose="products"`): Multi-select picker up to remaining slots, duplicate `publicId` blocking (both picked and manual), ordering preservation with Move Up / Move Down / Set Primary / Remove (`sortOrder: idx`), and expandable manual reference fallback.
- Backend attachment errors (e.g., `409 MEDIA_ASSET_DELETING`) continue to surface through `formatCatalogError()` inside each dialog.
- No direct browser-to-Cloudinary calls or guessed `publicId`s.

---

## 3. Workstream 2 — Store Settings: `maxActiveCustomerPickupOrders`

- `apps/admin/src/features/settings/settingsConstants.js`:
  - Added `maxActiveCustomerPickupOrders: { min: 1, max: 20 }` to `SETTING_LIMITS`.
  - Added integer-only validation (`1..20`, rejecting decimals, negatives, empty, and out-of-range values).
  - Added `Maximum Active Customer Pickup Orders` to `diffSettings()`.
- `apps/admin/src/pages/SettingsPage.jsx`:
  - Added `maxActiveCustomerPickupOrders` to `toDraft()` without substituting a fake default on missing/failed responses.
  - Rendered **Maximum Active Customer Pickup Orders** with helper text *"Maximum number of active pay-at-store pickup orders allowed per registered customer at a time. (1–20)"* inside a clean 2×2 grid (**Inventory Reservations & Pickup Limits**).
  - Preserved review-diff confirmation modal and changed-fields-only `PATCH` payload.
  - Updated `handleConfirmSave()` to apply server-returned `res.data` only after a successful `PATCH` response and still refresh from `GET /admin/settings`.
  - Updated `loadSettings()` so non-`403` reload/network failures preserve already-loaded settings and show a retryable alert banner rather than wiping the form. Initial load failures still show the error card without substituting default `2`.

---

## 4. Role Restrictions

- `MediaPage`, `MediaPickerDialog`, and `SettingsPage` check `isAdminRole(user?.role)` before issuing requests and handle `403` responses safely.
- `staff` users receive **Access restricted** views with zero calls to `/admin/media` or `/admin/settings`.
- Existing backend `requireAdmin` RBAC was not modified.

---

## 5. Verification Results

- **Admin (`d:\rup\apps\admin`):**
  - `npm test`: **`11/11` files passed, `52/52` tests passed, `0` skipped, `0` failed** (`10.09s`, `exit 0`).
    - `src/test/mediaAndSettings.test.jsx`: **`6/6`** (helper validation incl. `maxActiveCustomerPickupOrders` boundaries/decimals/empty, server-backed listing/pagination/filters/empty/error/retry/stale-response protection, no `deleteToken`, upload refresh + SVG/duplicate guards, `409`/`503`/confirmed delete lifecycle, `staff` zero-API block, `maxActiveCustomerPickupOrders` diff-only `PATCH`/`422`/refresh/reload-network preservation, `403` + initial network error without fake default).
    - `src/test/mediaPicker.test.jsx`: **`4/4`** (category locked purpose + ineligible blocking + nested Escape isolation + `409` rejection + strict `{ url, publicId }`, brand logo strict payload, product multi-select + duplicate blocking + reorder + primary + variant attach, `staff` zero-API block inside `MediaPickerDialog`).
    - All 9 existing admin test files remained green (`catalogUtils`, `apiClient`, `adminAuth`, `adminRoutesAndLayout`, `categoriesAndBrands`, `orders`, `overviewDashboard`, `inventory`, `productsAndVariants`).
  - `npm run build`: succeeded (`6.26s`, `1651` modules transformed, `exit 0`).
    - `dist/index.html` `0.88 kB`, `dist/assets/index-DzYyJK7P.css` `25.52 kB`, `dist/assets/index-pN9c6lxU.js` `533.10 kB`.
  - `npm ls --depth=0`: clean (`exit 0`).
  - `npm audit --omit=dev` & `npm audit`: **`found 0 vulnerabilities`** (`exit 0`).
- **Backend (`server/`):** Zero files changed; backend tests not rerun (unchanged from approved Phase 6B.3.5.1 baseline: `23/23` files, `265/265` tests).
- **Storefront (`apps/storefront/`):** Untouched.
- **Dependencies & lockfiles:** Unchanged.

---

## 6. Known Limitations

1. **No server-side text search on Media Library:** `GET /api/v1/admin/media` filters strictly by `purpose`, `status`, and `needsManualReview`; free-text search by `publicId` is intentionally not fabricated client-side over partial pages.
2. **Upload stays on Media Library page:** `MediaPickerDialog` selects from existing managed assets rather than embedding inline uploads inside every catalog form.
3. **No bulk media actions:** Single-asset upload and single-asset permanent deletion only, matching backend safety guarantees.
4. **Live browser / staging verification pending:** Real Cloudinary image rendering, cross-subdomain cookies, and full live Render/Atlas checks remain scheduled for staging verification.
