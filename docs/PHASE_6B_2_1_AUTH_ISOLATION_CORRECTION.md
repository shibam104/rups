# Phase 6B.2.1 — Auth Isolation Corrective Patch Report

**Phase:** 6B.2.1 (Corrective Patch on Phase 6B.2)  
**Date:** 2026-12-31  
**Status:** Complete — awaiting source ZIP review and approval (Phase 6B.3 **not** started)

---

## 1. Corrections Implemented

### 1.1 Disabled Legacy `/api/v1/auth` Routes in Production (and Staging)
- **Root cause:** `server/src/routes/index.js` mounted `legacyAuthRoutes` (`/api/v1/auth/*`) unconditionally at module import time. That legacy namespace uses the shared `refresh_token` cookie (`Path=/api/v1/auth`) and permits multi-role / multi-origin access.
- **Fix:**
  - Converted `server/src/routes/index.js` to export `createApiV1Routes(env = getEnv())` (called per `createApp(env)` in `server/src/app.js` instead of executing once at module load).
  - `/api/v1/auth/storefront` and `/api/v1/auth/admin` are always mounted.
  - `/api/v1/auth` (legacy) is mounted **only** when `env.NODE_ENV === 'development' || env.NODE_ENV === 'test'`.
  - In `production` (and `staging`, matching production routing parity), requests to `/api/v1/auth/*` return the standard `404 NOT_FOUND` envelope with zero fallback to the legacy namespace.
- **Backward compatibility:** Existing local development workflows and all legacy backend tests (`auth.test.js`, etc.) continue working unchanged under `development` and `test`.

### 1.2 Enforced App-Specific Roles on Protected Authentication Routes
- **Root cause:** `createAuthRouter()` attached `authenticate` to `GET /me`, `PATCH /me`, and `POST /change-password`, but did not attach role middleware matching the application namespace.
- **Fix:** Reused existing RBAC helpers from `server/src/middleware/rbac.js` inside `server/src/modules/auth/auth.routes.js`:
  - `storefrontAuthRoutes`: `[authenticate, requireCustomer]` on `GET /me`, `PATCH /me`, and `POST /change-password`.
  - `adminAuthRoutes`: `[authenticate, requireStaffOrAdmin]` on `GET /me`, `PATCH /me`, and `POST /change-password`.
  - `legacyAuthRoutes` (`development`/`test` only): `[authenticate]` only (compatibility preserved).
  - `authenticate` always executes **before** role authorization (unauthenticated calls still return `401 AUTH_REQUIRED`; cross-app authenticated calls return `403 FORBIDDEN`).
  - Global `changePassword` behavior (atomic revocation of all active refresh-token families and app scopes for that user) and exact `res.clearCookie()` matching attributes are unchanged.

---

## 2. Exact Files Changed and Created

### Created
- `docs/PHASE_6B_2_1_AUTH_ISOLATION_CORRECTION.md` — This report.

### Modified
- `server/src/modules/auth/auth.routes.js` — Added `roleMiddleware` option to `createAuthRouter()`, applying `requireCustomer` (storefront) and `requireStaffOrAdmin` (admin) after `authenticate` on `/me`, `PATCH /me`, and `/change-password`.
- `server/src/routes/index.js` — Exported `createApiV1Routes(env = getEnv())` and conditionally mounted legacy `/auth` strictly for `development` and `test`.
- `server/src/app.js` — Wired `createApiV1Routes(env)`.
- `server/tests/authIsolation.test.js` — Added 2 comprehensive HTTP-level regression tests (+2 total: `6 → 8` tests in file).
- `docs/API_DESIGN.md` — Documented deprecation of `/api/v1/auth/*` (`development`/`test` only) and protected-route RBAC guards.
- `docs/IMPLEMENTATION_ROADMAP.md` — Recorded Phase 6B.2.1 corrections.

No frontend files, cookie names/paths, `appScope` rules, CORS/Origin policies, dependencies, Razorpay logic, or order/inventory logic were modified.

---

## 3. Regression Tests & Actual Execution Results

### New Tests in `server/tests/authIsolation.test.js` (+2 tests)
1. **Protected-route RBAC (`enforces app-specific roles on protected routes...`):**
   - Unauthenticated `GET /api/v1/auth/storefront/me` & `GET /api/v1/auth/admin/me` → `401`.
   - Customer access token against `GET /api/v1/auth/admin/me`, `PATCH /api/v1/auth/admin/me`, `POST /api/v1/auth/admin/change-password` → `403 FORBIDDEN` (and customer profile & refresh token remain untouched).
   - Staff and Admin access tokens against `GET /api/v1/auth/storefront/me`, `PATCH /api/v1/auth/storefront/me`, `POST /api/v1/auth/storefront/change-password` → `403 FORBIDDEN` (profiles untouched).
   - Customer → storefront `/me` (`200`), Staff → admin `/me` (`200`), Admin → admin `/me` (`200`).
   - Legacy `/api/v1/auth/me` remains `200` for both customer and admin in `test`.
2. **Legacy route disabling (`disables legacy /api/v1/auth routes in production and staging...`):**
   - `NODE_ENV=development`: `POST /api/v1/auth/login` → `200` (`refresh_token` cookie).
   - `NODE_ENV=production`: all 7 legacy endpoints (`POST /register`, `POST /login`, `POST /refresh`, `POST /logout`, `GET /me`, `PATCH /me`, `POST /change-password`) return `404 NOT_FOUND`; `POST /api/v1/auth/storefront/login` and `POST /api/v1/auth/admin/login` remain `200` with `Secure` isolated cookies.
   - `NODE_ENV=staging`: `POST /api/v1/auth/login` returns `404 NOT_FOUND`.

### Live Execution Results
| Package | Command | Exit | Result |
|---|---|---:|---|
| `server` | `npm test` | `0` | **20 / 20** test files · **191 / 191** tests passed · `119.09s` |
| `apps/storefront` | `npm test` | `0` | **19 / 19** test files · **62 / 62** tests passed · `25.28s` |
| `apps/storefront` | `npm run build` | `0` | Vite `v6.4.6` · `1647` modules · `8.47s` (`index-CpinBccl.js 387.00 kB`, gzip `111.93 kB`) |
| `apps/admin` | `npm test` | `0` | **10 / 10** test files · **45 / 45** tests passed · `20.20s` |
| `apps/admin` | `npm run build` | `0` | Vite `v6.4.6` · `1642` modules · `9.33s` (`index-kvKoDIkK.js 474.37 kB`, gzip `125.44 kB`) |

**Grand Total:** **49 / 49 test files · 298 / 298 tests passed · 0 failed · 2 / 2 production builds succeeded.**

*Note:* During the non-test (`NODE_ENV=staging` / `production`) sub-tests in `authIsolation.test.js`, `express-rate-limit` emitted the pre-existing `ERR_ERL_CREATED_IN_REQUEST_HANDLER` stderr warning (`server/src/middleware/rateLimit.js`), intentionally left untouched because `RATE-001` belongs to Phase 6B.3.

---

## 4. Remaining Authentication Limitations

- Access JWTs are stateless until expiration (15m) and encode `role`/`sub` — revoking a refresh token or changing a password invalidates future refreshes immediately, while existing unexpired access JWTs are rejected on deactivation via `User.findById(...).select('isActive')` in `authenticate`.
- `/api/v1/auth/admin/change-password` is mounted for `staff`/`admin` and `/api/v1/auth/storefront/change-password` for `customer`; neither app exposes password-reset-by-email yet.
- Same-site custom subdomains (`shop.`, `admin.`, `api.<CUSTOM_DOMAIN>`) and replacing `https://api.example.com` in both `vercel.json` files remain owner deployment actions.
- Remaining Phase 6B.3+ items (`DEP-001`, `DEP-002`, `PAY-002`, `MEDIA-001`, `MEDIA-002`, `ORDER-001`, `RATE-001`, `SEC-002`, `SCHED-001`, `LOG-001`, `USER-001`, `DOC-001`) are unchanged.

**Production Decision:** Still **HOLD** pending `DEP-001`, custom-domain provisioning, `api.example.com` replacement, and live staging verification. Phase 6B.3 has **not** been started.
