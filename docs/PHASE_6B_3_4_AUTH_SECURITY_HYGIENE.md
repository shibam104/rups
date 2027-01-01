# Phase 6B.3.4 — Authentication Defense-in-Depth & Security Hygiene

**Status:** Implemented — Pending Review (updated by Phase 6B.3.4.1 generic credential redaction patch; do not begin Phase 6B.3.5 until approved)  
**Scope:** Findings `SEC-002`, `LOG-001`, `USER-001`, and `DOC-001` only. Zero dependency/lockfile/Node-engine changes, zero Razorpay/payment/webhook/refund/order/inventory/rate-limit/media/scheduler changes. Frontend edits are limited strictly to attaching `X-Requested-With: fetch` on refresh/logout requests.

---

## 1. Findings Addressed & Existing Implementation Inspected

| Finding | Verified Pre-Fix State | Remediation |
|---|---|---|
| **`SEC-002`** | `assertAllowedOriginIfPresent()` in `server/src/modules/auth/auth.controller.js` silently returned when `Origin` was absent on cookie mutation endpoints (`/refresh`, `/logout`). `X-Requested-With` was not in CORS `allowedHeaders` or frontend refresh/logout requests. | Added `assertCsrfSafeForCookieMutation()` on `/refresh` and `/logout` across `storefront`, `admin`, and `legacy` namespaces; added `'X-Requested-With'` to CORS `allowedHeaders`; attached `'X-Requested-With': 'fetch'` to both storefront and admin refresh/logout requests. |
| **`LOG-001`** | `server/src/config/logger.js` lacked redaction paths for `guestAccessToken`, `guestAccessTokenHash`, `guestToken`, `razorpayKeySecret`, `razorpayWebhookSecret`, `cloudinaryApiSecret`, `email`, `phone`, `passwordConfirmation`, `credentials`, `req.headers["x-guest-token"]`, nested/array paths, and `req.body.guest.*`. | Expanded `redactPaths` via `REDACT_FIELDS` covering top-level, `*.field`, `*.*.field`, `*.[*].field`, `req.body.*`, `body.*`, `req.headers["x-guest-token"]`, `req.body.guest.{email,phone,name}`, and `*.customerSnapshot.{email,phone}`. Exported `createLogger(options, destination)` for testing. |
| **`USER-001`** | `updateCustomerStatus()` in `server/src/modules/users/user.service.js` updated `User.isActive` and called `RefreshToken.updateMany(...)` sequentially outside any transaction. | Wrapped both operations inside a single MongoDB transaction (`dbSession.withTransaction`), committing or rolling back atomically. Reactivation never restores previously revoked tokens. |
| **`DOC-001`** | `changePassword()` allowed reusing the current password; `seedAdmin.js` allowed 8-char passwords with no production confirmation and logged raw email; `docs/API_DESIGN.md` listed unimplemented `POST /orders/guest/resend-link` and drifted on a few route details; `.gitignore` did not exclude `*.zip`. | Added `PASSWORD_REUSE_NOT_ALLOWED` check in `changePassword()`; hardened `seedAdmin.js` (min 12 chars, `ADMIN_SEED_CONFIRM=CREATE_INITIAL_ADMIN` in prod, safe non-PII logs, testable helpers); reconciled `docs/API_DESIGN.md`; added `*.zip` to `.gitignore` without deleting existing archives. |

---

## 2. Workstream 1 — `SEC-002`: CSRF Defense-in-Depth Contract

Applies to:
- `POST /api/v1/auth/storefront/refresh` & `POST /api/v1/auth/storefront/logout`
- `POST /api/v1/auth/admin/refresh` & `POST /api/v1/auth/admin/logout`
- `POST /api/v1/auth/refresh` & `POST /api/v1/auth/logout` *(legacy dev/test only)*

Contract implemented in `assertCsrfSafeForCookieMutation(req, allowedOrigins)`:
1. **`Sec-Fetch-Site` check (when present):** Must be `same-origin` or `same-site`. `cross-site`, `none`, or any other value returns **`403 CSRF_CHECK_FAILED`**, even if `Origin` or `X-Requested-With: fetch` is supplied.
2. **`Origin` check (when present):** Must exactly match the namespace allowlist (`STOREFRONT_ORIGIN` for storefront, `ADMIN_ORIGIN` for admin, `env.allowedOrigins` for legacy). Any mismatch (including cross-app or `Origin: null`) returns **`403 CORS_ORIGIN_DENIED`**, even if `X-Requested-With: fetch` is supplied.
3. **Missing `Origin`:** **Never** automatically exempted. The request must supply **`X-Requested-With: fetch`** (case-insensitive exact value `'fetch'`), otherwise **`403 CSRF_CHECK_FAILED`**.

Non-browser / test-client usage: Legitimate non-browser callers (curl, Supertest) pass `-H "X-Requested-With: fetch"` without spoofing browser headers. Browser cross-origin requests cannot attach `X-Requested-With` without passing CORS preflight against exact allowlisted origins.

Frontend changes (strictly scoped to CSRF headers):
- `apps/storefront/src/services/apiClient.js` (`POST /auth/storefront/refresh`)
- `apps/storefront/src/features/auth/authService.js` (`POST /auth/storefront/logout`)
- `apps/admin/src/services/apiClient.js` (`POST /auth/admin/refresh`)
- `apps/admin/src/features/auth/authService.js` (`POST /auth/admin/logout`)

Refresh cookie flags (`HttpOnly`, `SameSite=Lax`, `Secure` in prod and HTTPS staging, host-only with no `Domain`, app-scoped `Path`) remain unchanged.

---

## 3. Workstream 2 — `LOG-001`: Pino Redaction

- Expanded `REDACT_FIELDS` in `server/src/config/logger.js` to include:
  - Passwords/auth: `password`, `passwordHash`, `passwordConfirmation`, `confirmPassword`, `currentPassword`, `newPassword`, `ADMIN_SEED_PASSWORD`, `token`, `refreshToken`, `refresh_token`, `accessToken`, `access_token`, `tokenHash`, `JWT_ACCESS_SECRET`, `GUEST_TOKEN_SECRET`, `credentials`
  - Generic credentials *(expanded in Phase 6B.3.4.1)*: `apiKey`, `api_key`, `API_KEY`, `apiSecret`, `api_secret`, `API_SECRET`, `clientSecret`, `client_secret`, `CLIENT_SECRET`, `keySecret`, `key_secret`, `webhookSecret`, `webhook_secret`, `authorization`, `Authorization`, `cookie`, `Cookie`, and bracket-quoted `set-cookie`/`Set-Cookie` (required by `fast-redact` for hyphenated keys)
  - Guest tokens: `guestToken`, `guestAccessToken`, `guestAccessTokenHash`
  - Provider secrets: `razorpayKeySecret`, `razorpayWebhookSecret`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `cloudinaryApiSecret`, `CLOUDINARY_API_SECRET`, `emailApiKey`, `EMAIL_API_KEY`
  - Contact PII: `email`, `phone`
- Applied across top-level, `*.<field>`, `req.body.<field>`, `body.<field>`, `*.*.<field>`, `*.[*].<field>` (plus matching bracket-quoted forms `["<field>"]`, `*["<field>"]`, `req.body["<field>"]`, `body["<field>"]`, `*.*["<field>"]`, `*.[*]["<field>"]` for `set-cookie`/`Set-Cookie`), headers/response headers (`req.headers.authorization`, `req.headers.cookie`, `req.headers["x-razorpay-signature"]`, `req.headers["x-guest-token"]`, `res.headers["set-cookie"]`), and nested guest/snapshot paths (`req.body.guest.{email,phone,name}`, `*.customerSnapshot.{email,phone}`).
- Harmless operational fields (`requestId`, `method`, `path`, `statusCode`, `durationMs`, `orderId`, `orderNumber`, `userId`, `role`) remain readable.
- Error objects with secret properties attached have those properties redacted. Note: callers must still avoid interpolating secrets into `Error.message`.

---

## 4. Workstream 3 — `USER-001`: Atomic Customer Deactivation

`updateCustomerStatus(id, isActive)` in `server/src/modules/users/user.service.js`:
- Runs `User.findOneAndUpdate({ _id: id, role: 'customer' }, { $set: { isActive } }, { new: true, session: dbSession })` and (when `!isActive`) `RefreshToken.updateMany({ userId: customer._id, revokedAt: null }, { $set: { revokedAt: new Date() } }, { session: dbSession })` inside a single `dbSession.withTransaction(...)`.
- Failure in either operation aborts the transaction so `isActive` and `revokedAt` remain consistent.
- Reactivation (`isActive: true`) does not restore revoked refresh tokens; a fresh login is required.
- Concurrent `updateCustomerStatus(id, false)` vs. `refresh()` serialize on the shared `RefreshToken` document write lock inside WiredTiger transactions, guaranteeing `isActive === false` and `0` active refresh tokens upon completion.

---

## 5. Workstream 4 — `DOC-001`: Security & Documentation Hygiene

### A. Password Reuse Prevention
- `changePassword()` checks `bcrypt.compare(newPassword, user.passwordHash)` (catching exact matches and bcrypt 72-byte collisions) and rejects reuse with `400 PASSWORD_REUSE_NOT_ALLOWED`, preserving the existing password policy (`min 8`, `max 128`) and atomic all-scope token revocation.

### B. Admin Seed Production Safeguards (`server/src/scripts/seedAdmin.js`)
- Enforces `ADMIN_SEED_EMAIL` (valid email format) and `ADMIN_SEED_PASSWORD` (**12–128 characters**).
- Requires explicit confirmation in production: `ADMIN_SEED_CONFIRM=CREATE_INITIAL_ADMIN` (checked **before** opening a MongoDB connection).
- Never echoes passwords/secrets and logs `{ alreadyExists: true }` / `{ created: true }` instead of raw email.
- Never overwrites an existing user account (idempotent skip).
- Production usage (manual operator execution only — never run automatically):
  ```bash
  NODE_ENV=production ADMIN_SEED_NAME="Store Admin" ADMIN_SEED_EMAIL="owner@your-domain.com" ADMIN_SEED_PASSWORD="<12+-char-password>" ADMIN_SEED_CONFIRM=CREATE_INITIAL_ADMIN npm run seed:admin
  ```
- Exported pure helpers (`validateSeedAdminEnv`, `runSeedAdmin`) guarded by an `isMainModule` check so automated tests never connect to a live database or call `process.exit(1)`.

### C. API Documentation Parity (`docs/API_DESIGN.md`)
- Marked `POST /api/v1/orders/guest/resend-link` as **Deferred / Not Implemented** (not implemented in this phase).
- Updated §2.2 to document the `SEC-002` CSRF contract and exact namespace role guards.
- Corrected §2.3 heading from `/api/v1/catalog` to the actual mounts (`/api/v1/categories`, `/api/v1/brands`, `/api/v1/products`).
- Corrected §2.5 `POST /orders` note (guest tokens are returned in the checkout response, never emailed).
- Added implemented `POST /api/v1/admin/variants/:variantId/restore` to §3.1.
- Aligned `GET /admin/customers` and `GET /admin/customers/:id` descriptions with the actual implemented profile-only DTOs.

### D. Repository Archive Hygiene
- Added `*.zip` to root `.gitignore` so review/release ZIPs are never committed to Git or pulled into deployment build contexts.
- Did **not** delete existing `cosmetics-store-phase-6b331.zip`. Vercel/Render configs remain untouched (`apps/storefront`, `apps/admin`, and `server` deploy from their subdirectories).

---

## 6. Verification Results

### Phase 6B.3.4.1 Final Backend Verification
- **Backend (`server/npm test`):** **`22/22` files passed, `258/258` tests passed, `0` skipped, `0` failed** (`143.05s`, `exit 0`), **`0` `ERR_ERL_` warnings**.
  - `tests/securityHygiene.test.js`: **`8/8`** (`SEC-002` matrix, `LOG-001` original + generic credential alias redaction & diagnostics, `USER-001` atomic deactivation/rollback/concurrency, `DOC-001` password reuse & `seedAdmin` guardrails).
  - `tests/authIsolation.test.js`: **`8/8`** (unchanged from Phase 6B.3.4).
  - `tests/auth.test.js`: **`13/13`** (unchanged from Phase 6B.3.4).
  - `tests/authorization.test.js`: **`4/4`**.
  - `tests/rateLimit.test.js`: **`7/7`**.
- **Storefront (`apps/storefront`, unchanged in Phase 6B.3.4.1 — verified in Phase 6B.3.4):** **`19/19` files passed, `63/63` tests passed**, production `vite build` succeeded.
- **Admin (`apps/admin`, unchanged in Phase 6B.3.4.1 — verified in Phase 6B.3.4):** **`10/10` files passed, `46/46` tests passed**, production `vite build` succeeded.
- **Combined total:** **`51/51` test files, `367/367` tests passed.**
- **Dependencies & manifests:**
  - `server` `npm ls --depth=0`: clean (all 18 direct packages satisfied).
  - `server` `npm audit --omit=dev` and `npm audit`: **`found 0 vulnerabilities`**.
  - All 6 `package.json`/`package-lock.json` timestamps remain `2026-12-31 02:16` (0 changes).

---

## 7. Known Limitations

1. **String-interpolated error messages:** Pino redacts structured object properties, headers, body fields, and custom properties on `err`, but cannot strip secrets interpolated directly inside free-form `Error.message` strings; callers must continue sanitizing error messages.
2. **Deeply nested arbitrary paths (>2 levels):** Pino `fast-redact` does not support unbounded `**` recursion; explicit paths cover the application's schemas (`*.field`, `*.*.field`, `*.[*].field`, `req.body.*`, `req.body.guest.*`, `*.customerSnapshot.*`).
3. **Existing `cosmetics-store-phase-6b331.zip` retained:** Left intact on disk (excluded by `.gitignore` and excluded from the new archive) pending owner cleanup decision.
4. **Deferred endpoints/cleanups:** `POST /api/v1/orders/guest/resend-link`, Mongoose 9 `{ new: true }` warnings, admin Media Library/Picker UI wiring, and `Phase 6B.3.5+` items remain untouched.
