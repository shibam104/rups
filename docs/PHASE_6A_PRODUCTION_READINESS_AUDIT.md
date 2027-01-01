# Phase 6A — Production Readiness Audit Report

**Audit Date:** 2026-12-30  
**Audit Mode:** Strictly Read-Only (zero source, config, dependency, schema, test, or existing documentation modifications)  
**Target Deployment Stack:** Vercel (`apps/storefront`, `apps/admin`), Render (`server`), MongoDB Atlas (Replica Set), Cloudinary, Razorpay, Resend  
**Overall Production Decision:** **HOLD — Production deployment is NOT recommended until blocking findings are remediated.**

---

## 1. Executive Summary

The core application engineering across Phases 0–5 is notably strong for a single-store cosmetics e-commerce and in-store pickup platform. MongoDB transactions, lease-fenced idempotency (webhooks, payment initiation, email notifications, media deletion), integer-paise monetary accounting, immutable order snapshots, append-only inventory ledger guards, raw-body Razorpay HMAC verification, in-memory JWT storage, Sharp image decoding, and strict Zod validation are consistently implemented. All automated test suites pass (**254 / 254 tests across 46 test files**) and both Vite production builds succeed cleanly.

However, **deployment to production right now would fail or introduce critical security, data-integrity, and auditability defects**. Eight production-blocking issues were identified:

| Blocker ID | Severity | Risk Summary |
|---|---|---|
| `DB-001` | **CRITICAL** | `autoIndex: false` in production with zero index-sync or migration script; a fresh MongoDB Atlas database will start without unique, partial-unique, TTL, or compound indexes. |
| `AUTH-001` | **HIGH** | Storefront and Admin share a single `REFRESH_COOKIE_NAME` (`refresh_token`) and path (`/api/v1/auth`), causing cross-app session overwrite, token-reuse revocation, and cross-app logout in the same browser. |
| `AUTH-002` | **HIGH** | `SameSite=Lax` refresh cookies are dropped by browsers on cross-site requests between default `*.vercel.app` and `*.onrender.com` domains, breaking session refresh and logout. |
| `PAY-001` | **HIGH** | `refund.service.js` reads `adminUser._id`, whereas `authenticate` populates `req.user.id` only — every HTTP refund records `refundRequestedBy: undefined/null`, breaking financial audit attribution. |
| `DEP-001` | **HIGH** *(CVSS critical/high advisories)* | Runtime production dependency audit (`npm audit --omit=dev`) reports `mongodb 6.22.0` (critical), `mongoose 8.24.15` (critical), and `zod 3.25.76` (high) in `server`. |
| `DEPLOY-001` | **HIGH** | Both `apps/storefront` and `apps/admin` use `createBrowserRouter` with no `vercel.json` SPA rewrite configuration; hard reloads and deep links return HTTP `404` on Vercel. |
| `DEPLOY-002` | **HIGH** | `env.js` lacks production sanity guards; `NODE_ENV=production` boots silently with `http://localhost` origins, `rzp_test_*` keys, `BCRYPT_ROUNDS=4`, or `EMAIL_ENABLED=false`. |
| `SEC-001` | **HIGH** | The `PAY_AT_STORE` active-order anti-hoarding cap applies only to guest orders (`isGuestOrder === true`), allowing a registered customer to hold unlimited 24-hour inventory reservations. |

**Recommendation:** **HOLD**. Execute a targeted Phase 6B remediation cycle (see §8), re-run all tests/builds/audits, verify external cloud configurations on staging under custom subdomains, and conduct a Go/No-Go re-check before launching live traffic.

---

## 2. Audit Coverage

### 2.1 Audited Domains (Areas A–M)

- **A. Architecture & Runtime Configuration:** Entry points, graceful shutdown, MongoDB connection/topology check, environment validation, `.gitignore`, Node engine requirements (`>=20.0.0`, runtime `v22.15.0`).
- **B. Database & Index Integrity:** `autoIndex` behavior, schema indexes, unique/partial/TTL constraints, transaction usage, replica-set startup gate.
- **C. Authentication & Session Lifecycle:** Registration, login, JWT access tokens, opaque refresh tokens, cookie scope/flags, token rotation & reuse detection, password change, logout, Origin checks, admin/staff/customer RBAC.
- **D. Catalog, Cart & Guest Access:** Product/variant separation, public batch-lookup hydration, cart versioning, guest token derivation, `X-Guest-Token` header-only enforcement, CORS header allowlist, guest `sessionStorage` trade-offs.
- **E. Order Lifecycle & Inventory Ledger:** Reservation TTLs, `PAY_AT_STORE` vs. `RAZORPAY` state machines, anti-hoarding caps, sorted `variantId` locking, append-only ledger guards, cancellation and no-show rules, admin order DTO completeness.
- **F. Razorpay Payments, Webhooks & Refunds:** Raw-body middleware ordering, HMAC-SHA256 `timingSafeEqual`, webhook lease fencing, SDK timeout configuration, initiation lease/orphan tracking, refund eligibility/validation, audit attribution (`refundRequestedBy`).
- **G. Media & Cloudinary Integration:** Multer `memoryStorage()`, MIME + magic-byte + Sharp full-pixel decode (5 MB, 6000 px, 25 MP), SVG rejection, environment folder scoping, `media_assets` `AVAILABLE`/`DELETING` lease lifecycle, recovery gaps, missing listing endpoint.
- **H. Transactional Email Notifications:** Outbox atomicity, `claimNextNotification()` attempt-limit guard, `failExhaustedNotifications()` recovery, lease-token fencing, Resend adapter, HTML escaping.
- **I. Background Scheduler & Multi-Instance Safety:** `createReconciliationScheduler()`, overlap protection, shutdown draining, horizontal scaling hazards.
- **J. Input Validation, Rate Limiting & HTTP Security:** Helmet, `x-powered-by`, CORS, JSON body limits, Zod `.strict()` schemas, `$`/`.` key rejection, `express-rate-limit` store & bucket design, `trust proxy`.
- **K. Frontend Security & Build Integrity:** Storefront & Admin API clients, token storage, XSS sink grep (`dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`), router setup, Vite production builds, missing CSP/security headers and SPA rewrites.
- **L. Dependencies & Supply Chain:** Live `npm audit` (both `--omit=dev` runtime-only and full including devDependencies) across `server`, `apps/storefront`, and `apps/admin`; exact lockfile versions.
- **M. Operations, Logging & Documentation Drift:** Pino redaction paths, error-detail leakage in `staging`, `seedAdmin.js` guardrails, repo archive hygiene, doc-to-implementation parity.

### 2.2 Exact Files Inspected

- **Root & Documentation:** `.gitignore`, directory listings of `/`, `apps/storefront/`, `apps/admin/`, `server/src/scripts/`; `docs/API_DESIGN.md`, `docs/DATABASE_DESIGN.md`, `docs/ORDER_LIFECYCLE.md`, `docs/IMPLEMENTATION_ROADMAP.md`.
- **Backend (`server/`):**
  - Config & bootstrap: `package.json`, `.env.example`, `src/app.js`, `src/server.js`, `src/config/env.js`, `src/config/db.js`, `src/config/logger.js`, `src/config/razorpay.js`, `src/routes/health.routes.js`, `src/routes/index.js`, `src/scripts/seedAdmin.js`.
  - Middleware: `src/middleware/auth.js`, `src/middleware/rbac.js`, `src/middleware/validate.js`, `src/middleware/rateLimit.js`, `src/middleware/errorHandler.js`, `src/middleware/requestLogger.js`.
  - Jobs: `src/jobs/scheduler.js`, `src/jobs/expireReservations.job.js`, `src/jobs/reconcilePayments.job.js`.
  - Modules: `auth/` (`auth.controller.js`, `auth.routes.js`, `auth.service.js`, `refreshToken.model.js`), `users/` (`user.model.js`, `user.routes.js`, `user.service.js`), `categories/*`, `brands/*`, `products/*`, `media/` (`media.routes.js`, `media.controller.js`, `media.validation.js`, `mediaAsset.model.js`, `media.service.js`), `settings/` (`settings.routes.js`, `settings.controller.js`, `settings.validation.js`, `storeSetting.model.js`, `settings.service.js`), `inventory/` (`inventory.routes.js`, `inventory.controller.js`, `inventory.validation.js`, `inventoryTransaction.model.js`, `inventory.service.js`), `orders/` (`order.model.js`, `order.routes.js`, `order.controller.js`, `order.validation.js`, `order.service.js`, `tax.js`), `payments/` (`payment.model.js`, `payment.routes.js`, `payment.controller.js`, `payment.validation.js`, `payment.service.js`, `refund.service.js`, `webhook.routes.js`, `webhook.service.js`, `webhookEvent.model.js`), `notifications/` (`notification.routes.js`, `notification.controller.js`, `notification.validation.js`, `notification.model.js`, `notification.worker.js`, `providers/resend.provider.js`, `templates/emailTemplates.js`).
  - Test check: `tests/refunds.test.js` (`refundRequestedBy` coverage check).
- **Storefront (`apps/storefront/`):** `package.json`, `.env.example`, `index.html`, `src/lib/config.js`, `src/services/apiClient.js`, `src/features/checkout/guestOrderStorage.js`, `src/features/checkout/razorpaySdk.js`, `src/features/checkout/checkoutIdempotencyStorage.js`, static XSS sink scan across `src/`.
- **Admin (`apps/admin/`):** `package.json`, `.env.example`, `index.html`, `src/lib/config.js`, `src/services/apiClient.js`, `src/app/router.jsx`, `src/pages/*`, `src/features/*`, static XSS sink scan across `src/`.

### 2.3 Items Outside Local Read-Only Audit Scope (Not Live-Verified)

The following external/infrastructure controls cannot be verified from the repository alone and require manual confirmation before launch:
- MongoDB Atlas cluster tier (M10+ recommended for dedicated ops/backups), network access/IP allowlist, continuous backup schedule, point-in-time recovery, and a live restore drill.
- Render service plan, instance count, health-check path, environment secrets, TLS termination / exact proxy hop count, auto-restart policy, and log retention.
- Vercel project settings (root directories, build commands, env vars, custom domains, DNS records, preview vs. production isolation).
- Razorpay Live Mode KYC activation, live webhook endpoint URL, subscribed webhook events (`payment.authorized`, `payment.captured`, `payment.failed`, `refund.processed`, etc.), and live webhook secret alignment.
- Cloudinary production folder scoping, upload/transformation limits, backup/versioning policy, and API key permissions.
- Resend verified sending domain, SPF/DKIM/DMARC DNS records, bounce/complaint monitoring, and production sending quota.
- External APM/error tracking (e.g., Sentry), uptime checks, and alerting on `needsManualReview`, webhook failures, exhausted emails, and refund reconciliation states.
- Phase 5F source-archive formal review status (`cosmetics-store-phase-5f.zip`, noted as pending source review prior to Phase 6A).

---

## 3. Findings Register

Summary count: **1 Critical · 7 High · 8 Medium · 5 Low · 1 Informational** (**22 findings total; 8 production blockers**).

### Critical

#### `DB-001` — `autoIndex: false` in Production Without an Index-Sync or Migration Script
- **Severity:** CRITICAL | **Category:** Database Integrity | **Blocker:** **Yes**
- **Location:** `server/src/config/db.js:41`; `server/package.json:10-16`; `server/src/scripts/` (contains only `seedAdmin.js`)
- **Evidence:** `mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, autoIndex: process.env.NODE_ENV !== 'production' })`. No index-creation, sync, or migration script exists anywhere in the repository.
- **Failure Scenario:** Deploying against a brand-new MongoDB Atlas production cluster leaves every collection with only the default `_id` index. Uniqueness, partial-unique, TTL, and compound indexes are never created (`users.email`, `refresh_tokens.tokenHash`, `refresh_tokens.expiresAt` TTL, `categories.slug`, `brands.slug`, `products.slug`, `product_variants.sku` / `optionKey`, `orders.orderNumber` / `guestAccessTokenHash` / `{ idempotencyScope, idempotencyKey }`, `webhook_events.{ provider, eventId }`, `payments.razorpayOrderId` / `razorpayPaymentId` / `razorpayRefundId` / `refundIdempotencyKey` / `orphanPaymentDetails.*`, `inventory_transactions` partial unique `INITIAL_STOCK`, `media_assets.publicId`, `notifications.idempotencyKey`).
- **Business Impact:** Silent catastrophic failure of idempotency, anti-duplication, webhook deduplication, inventory ledger guarantees, refresh-token cleanup, and query performance.
- **Remediation:** Add an idempotent `server/src/scripts/syncIndexes.js` script (`npm run db:sync-indexes`) calling `syncIndexes()` or `createIndexes()` across all registered models (prefer `createIndexes()` in production to avoid accidental destructive drops without explicit confirmation). Execute it as a mandatory pre-traffic deployment step and add a read-only startup verification check for critical unique indexes.
- **Required Tests:** Integration test verifying `syncIndexes` / `createIndexes` succeeds on a clean database with `autoIndex: false` and enforces duplicate rejection on `orders`, `payments`, `webhook_events`, `media_assets`, and `notifications`.

---

### High

#### `AUTH-001` — Shared Refresh Cookie Name and Path Between Storefront and Admin
- **Severity:** HIGH | **Category:** Authentication & Sessions | **Blocker:** **Yes**
- **Location:** `server/src/config/env.js:23` (`REFRESH_COOKIE_NAME: 'refresh_token'`); `server/src/modules/auth/auth.controller.js:7-16` (`path: '/api/v1/auth'`)
- **Evidence:** Both frontends authenticate against `/api/v1/auth/{login,refresh,logout}` and receive the exact same `refresh_token` cookie scoped to `/api/v1/auth`.
- **Failure Scenario:** A store owner or staff member logs into the Admin dashboard and also opens the Storefront (customer session) in the same browser. The second login overwrites the first session's cookie. When the first tab refreshes, it presents the second tab's token, rotating it and eventually triggering refresh-token reuse detection — revoking the entire token family and logging out both apps. Calling logout in one app clears the other's cookie.
- **Business Impact:** Broken multi-app sessions for staff/admin users testing or browsing the storefront in the same browser.
- **Remediation:** Partition refresh cookies per client application (distinct cookie names such as `sf_refresh_token` and `adm_refresh_token`, and distinct cookie paths or app-scoped auth mount prefixes `/api/v1/auth/storefront` and `/api/v1/auth/admin`), preserving `HttpOnly`, `Secure`, and `SameSite=Lax`.
- **Required Tests:** Supertest test simulating interleaved storefront and admin logins, refreshes, and logout in one cookie jar verifying zero cross-app interference.

#### `AUTH-002` — `SameSite=Lax` Breaks Cross-Site Refresh and Logout on Default Vercel + Render Domains
- **Severity:** HIGH | **Category:** Authentication & Deployment | **Blocker:** **Yes**
- **Location:** `server/src/modules/auth/auth.controller.js:11` (`sameSite: 'lax'`)
- **Evidence:** Cookie options set `sameSite: 'lax'`, `httpOnly: true`, `secure: env.isProduction`.
- **Failure Scenario:** `vercel.app` and `onrender.com` are distinct registrable sites on the Public Suffix List. Modern browsers withhold `SameSite=Lax` cookies on cross-site `fetch(..., { credentials: 'include' })` requests (`POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`). Users appear logged in briefly while the in-memory access JWT lives (15 minutes) and are logged out on every reload or refresh.
- **Business Impact:** Customer and admin authentication fails immediately in production if deployed on default provider subdomains.
- **Remediation:** Deploy all three services under a single custom registrable domain — e.g., `shop.<domain>`, `admin.<domain>`, `api.<domain>` — so cookies remain same-site with `SameSite=Lax` (strongly preferred over `SameSite=None`, which is degraded by Safari ITP and Firefox ETP). Document this DNS requirement as a hard deployment precondition.
- **Required Tests:** Staging browser smoke test verifying `Set-Cookie`, page-reload session restore, token refresh, and logout across Chrome, Safari, and Firefox on the actual staging subdomains.

#### `PAY-001` — `refund.service.js` Reads `adminUser._id` Instead of `adminUser.id`
- **Severity:** HIGH | **Category:** Payments & Auditability | **Blocker:** **Yes**
- **Location:** `server/src/middleware/auth.js:40-45`; `server/src/modules/payments/payment.controller.js:37-48`; `server/src/modules/payments/refund.service.js:214` and `:319`; `server/tests/refunds.test.js`
- **Evidence:** `authenticate` populates `req.user = { id: user._id.toString(), role: user.role, name: user.name, email: user.email }` (no `_id` field). `payment.controller.js` passes `req.user` directly to `initiateAdminRefund()`, which writes `'orphanPaymentDetails.$.refundRequestedBy': adminUser._id` (line 214) and `refundRequestedBy: adminUser._id` (line 319). Searching `server/tests/refunds.test.js` for `refundRequestedBy` returned **0 matches**.
- **Failure Scenario:** Every HTTP-initiated refund for both accepted and orphan payments silently persists `refundRequestedBy: null/undefined` instead of the authorizing administrator's ObjectId.
- **Business Impact:** Complete loss of non-repudiation and financial audit trail identifying which admin initiated refunds.
- **Remediation:** Replace `adminUser._id` with `adminUser.id` (explicitly converted via `new mongoose.Types.ObjectId(adminUser.id)` or guarded if missing) at both sites in `refund.service.js`.
- **Required Tests:** Add assertions in `server/tests/refunds.test.js` verifying `refundRequestedBy` equals the initiating admin's ObjectId for both accepted-payment and orphan-payment refunds over HTTP.

#### `DEP-001` — Production Runtime Dependency Vulnerabilities in `server`
- **Severity:** HIGH *(contains upstream critical/high advisories)* | **Category:** Supply Chain / Dependencies | **Blocker:** **Yes** *(until upgraded or formally risk-accepted)*
- **Location:** `server/package.json`; `server/package-lock.json`
- **Evidence:** Live `npm audit --omit=dev` in `server/` reported **3 vulnerabilities (2 critical, 1 high)**:
  - `mongodb` (`6.22.0`, transitive via `mongoose`, **critical**): SRV validation domain redirect; timeout behavior exposing other users' database replies; OIDC `ENVIRONMENT` confusion bypassing `ALLOWED_HOSTS`.
  - `mongoose` (`8.24.15`, direct, **critical**): flagged through `mongodb` dependency; npm fix suggests `mongoose@9.14.2` (SemVer major).
  - `zod` (`3.25.76`, direct, **high**): memory exhaustion when validating oversized constrained collections; npm fix suggests `zod@4.6.7` (SemVer major).
- **Failure Scenario:** MongoDB Atlas connections use `mongodb+srv://`, placing the SRV and timeout advisories directly in scope (the OIDC advisory applies only if Atlas OIDC auth is enabled). Express's `100kb` JSON body limit reduces `zod` memory-exhaustion exposure, but does not replace patching.
- **Business Impact:** Exposure to known driver/validation advisories in production payment and customer data handling.
- **Remediation:** Evaluate and upgrade `mongoose` (to a patched driver line / v9.x with full replica-set transaction regression testing) and `zod` (to v4.x, updating any changed APIs). Re-run all 147 backend tests and `npm audit --omit=dev`. If a major bump is temporarily deferred, document explicit compensating controls and a hard upgrade deadline.
- **Required Tests:** Full backend Vitest suite (147+ tests) plus Atlas staging connectivity/transaction smoke test and clean `npm audit --omit=dev`.

#### `DEPLOY-001` — Missing `vercel.json` SPA Rewrite Rules for Both Frontends
- **Severity:** HIGH | **Category:** Deployment Configuration | **Blocker:** **Yes**
- **Location:** `apps/storefront/` and `apps/admin/` (directory listings confirm no `vercel.json` in either folder)
- **Evidence:** Both Vite apps use React Router's `createBrowserRouter`, requiring fallback rewrites to `/index.html` on the static host.
- **Failure Scenario:** Direct navigation or browser refresh on `/products`, `/orders/lookup`, `/orders/:orderNumber`, `/inventory`, `/catalog`, `/orders/:id`, etc. returns HTTP `404 Not Found` from Vercel.
- **Business Impact:** Broken deep links, broken email order links, and broken page reloads for customers and staff.
- **Remediation:** Add `vercel.json` to both `apps/storefront/` and `apps/admin/` with `{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }` and security/CSP headers (cross-ref `FE-001`).
- **Required Tests:** Preview deploy on Vercel verifying direct reload (`F5`) on nested storefront and admin routes returns HTTP `200` and renders the expected route.

#### `DEPLOY-002` — Missing Production Sanity Guards in `env.js`
- **Severity:** HIGH | **Category:** Configuration Safety | **Blocker:** **Yes**
- **Location:** `server/src/config/env.js:6-86`
- **Evidence:** `envSchema` validates syntax only. When `NODE_ENV=production`, it permits:
  - `STOREFRONT_ORIGIN` / `ADMIN_ORIGIN` using `http://` or `localhost`
  - `RAZORPAY_KEY_ID` starting with `rzp_test_`
  - `BCRYPT_ROUNDS` as low as `4`
  - `EMAIL_ENABLED=false` (silently queuing emails forever without sending)
  - `MONGODB_URI` pointing to loopback (`127.0.0.1` / `localhost`)
  - `JWT_ACCESS_SECRET === GUEST_TOKEN_SECRET`
- **Failure Scenario:** A misconfigured Render production deployment boots cleanly while charging test cards, hashing passwords with weak cost factors, rejecting HTTPS browser origins, or silently never sending order confirmation emails.
- **Business Impact:** Revenue loss, weakened credential hashing, customer confusion, or broken checkout on launch day.
- **Remediation:** Extend `.superRefine()` in `env.js` with production-only assertions (requiring `https://` non-localhost origins, `rzp_live_` prefix unless an explicit opt-out flag is set for dry runs, `BCRYPT_ROUNDS >= 10`, distinct `JWT_ACCESS_SECRET` vs. `GUEST_TOKEN_SECRET`, non-loopback `MONGODB_URI`, and explicit warning/opt-in if `EMAIL_ENABLED=false`).
- **Required Tests:** Unit tests in `env` validation tests asserting each invalid production combination fails fast at startup.

#### `SEC-001` — No `PAY_AT_STORE` Active-Order Hoarding Cap for Registered Customers
- **Severity:** HIGH | **Category:** Business Logic Abuse / DoS | **Blocker:** **Yes**
- **Location:** `server/src/modules/orders/order.service.js:353-372`
- **Evidence:** `if (isGuestOrder && paymentMethod === 'PAY_AT_STORE')` enforces `settings.maxActiveGuestPickupOrders` (default `2`) only for guest orders. No equivalent cap exists for `isGuestOrder === false`.
- **Failure Scenario:** A single registered customer (or attacker who registers one free account) repeatedly creates `PAY_AT_STORE` orders (24-hour reservation TTL each) to lock all available inventory across SKUs at zero financial cost.
- **Business Impact:** Complete denial of stock to legitimate paying customers for up to 24 hours per cycle.
- **Remediation:** Enforce a configurable active `PAY_AT_STORE` order cap for registered customers (queried by `userId` and active pickup statuses `CONFIRMED`, `PACKING`, `READY_FOR_PICKUP`) inside the checkout transaction, alongside optional rate limiting on `POST /api/v1/orders`.
- **Required Tests:** Integration test verifying a registered customer hitting the cap receives `429` without reserving additional stock, while completed/cancelled orders free capacity.

---

### Medium

#### `PAY-002` — No Explicit HTTP Timeout on Razorpay SDK Client vs. 30-Second Initiation Lease
- **Severity:** MEDIUM | **Category:** Payments Reliability | **Blocker:** No (strongly recommended for 6B)
- **Location:** `server/src/config/razorpay.js:9-12`; `server/src/modules/payments/payment.service.js:15` (`INITIATION_LEASE_MS = 30_000`)
- **Evidence:** `new Razorpay({ key_id, key_secret })` passes no explicit request timeout.
- **Failure Scenario:** A stalled upstream Razorpay API call lasting longer than 30 seconds allows Worker B to reclaim the expired initiation lease and create a second provider order, producing orphan provider orders and manual-review load.
- **Business Impact:** Unnecessary duplicate provider orders and reconciliation noise during provider slowdowns.
- **Remediation:** Configure an explicit HTTP timeout strictly shorter than `INITIATION_LEASE_MS` (e.g., 10–15s timeout vs. 30s lease, or verify SDK timeout support and wrap calls with an `AbortController`/timeout guard while preserving ambiguous-outcome handling — never auto-retrying creation on timeout).
- **Required Tests:** Unit/integration test simulating a slow provider call exceeding timeout and confirming safe `UNKNOWN_PENDING_RECONCILIATION` handling before lease expiry.

#### `MEDIA-001` — No Recovery Job for Media Assets Stuck in `DELETING` After Process Crash
- **Severity:** MEDIUM | **Category:** Media Reliability | **Blocker:** No
- **Location:** `server/src/modules/media/media.service.js:480-560`; `server/src/jobs/scheduler.js:28-51`
- **Evidence:** `deleteImage()` transitions `media_assets` to `status: 'DELETING'` with a `deleteToken` and calls Cloudinary outside transactions. No scheduled recovery job exists in `scheduler.js` to resolve stale `DELETING` records.
- **Failure Scenario:** A server crash or Render restart between Phase A (DB claim) and Phase C (cleanup) leaves the record permanently in `DELETING`. Subsequent attach calls fail and retry deletes return `409 MEDIA_DELETE_IN_PROGRESS`.
- **Business Impact:** Permanently stuck media records requiring manual MongoDB intervention.
- **Remediation:** Record `deleteClaimedAt` / `deleteLeaseExpiresAt` on `MediaAsset` and add a bounded `reconcileDeletingMediaAssets()` job checking expired `DELETING` records against Cloudinary (re-running `destroy` or restoring `AVAILABLE` safely using `deleteToken`).
- **Required Tests:** Test simulating a stale `DELETING` asset recovered safely by the job without affecting an active deletion claim.

#### `MEDIA-002` — Missing `GET /api/v1/admin/media` Listing Endpoint
- **Severity:** MEDIUM | **Category:** Feature Completeness (Phase 5F Gap) | **Blocker:** No
- **Location:** `server/src/modules/media/media.routes.js:35-44`
- **Evidence:** Exposes only `POST /upload` and `DELETE /`.
- **Failure Scenario:** Admins cannot browse previously uploaded `media_assets`, identify unused assets or stuck `DELETING` rows, or pick existing library assets in catalog forms without knowing exact `publicId` strings.
- **Business Impact:** Operational friction and orphaned Cloudinary storage growth.
- **Remediation:** Implement paginated, filterable `GET /api/v1/admin/media` (admin-only, filtered by `purpose` and `status`, returning normalized non-internal fields) and integrate it into `apps/admin`.
- **Required Tests:** Backend RBAC/pagination/filter tests plus admin Media Library browsing tests.

#### `ORDER-001` — `GET /api/v1/admin/orders/:orderId` Omits Provider, Refund, and Orphan Fields
- **Severity:** MEDIUM | **Category:** Operations Completeness | **Blocker:** No
- **Location:** `server/src/modules/orders/order.service.js:95-153` (`formatOrder`)
- **Evidence:** The payments projection in `formatOrder()` returns only `id`, `provider`, `method`, `amountPaise`, `currency`, `status`, `refundStatus`, `capturedAt`, `recordedBy`, `createdAt`. It omits `razorpayOrderId`, `razorpayPaymentId`, `razorpayRefundId`, `refundLastCheckedAt`, `refundProcessedAt`, `refundFailureReason`, and `orphanPaymentDetails[]`.
- **Failure Scenario:** Admin UI cannot inspect orphan captured payments or refund reconciliation timestamps to execute safe manual refunds or decide whether `confirmRetryAfterReconciliation` is satisfied.
- **Business Impact:** Blocks safe self-service admin refund initiation and reconciliation triage in `apps/admin`.
- **Remediation:** Expose those fields strictly on admin-only order detail responses (never on customer or guest serializers, and hide PII/provider internals from `staff` where appropriate).
- **Required Tests:** Tests confirming admin sees provider/orphan/refund metadata while customer, guest, and staff responses remain minimized.

#### `RATE-001` — In-Memory Rate Limiter Store and Overly Broad Shared Auth Bucket
- **Severity:** MEDIUM | **Category:** Availability & Scaling | **Blocker:** No (becomes High if >1 Render instance)
- **Location:** `server/src/middleware/rateLimit.js:4-45`; `server/src/modules/auth/auth.routes.js:16-28`
- **Evidence:** Uses default `express-rate-limit` in-memory `MemoryStore`; `register`, `login`, and `refresh` share one `AUTH_RATE_LIMIT_MAX` (15 req / 15 min per IP) bucket; `/logout`, `/change-password`, and guest order/payment routes have no dedicated strict limiter beyond global `apiRateLimiter()`.
- **Failure Scenario:** Mobile carrier NAT or shared office/store Wi-Fi users routinely refreshing tabs can exhaust 15 requests/15 min and lock out logins (`429`). Scaling beyond 1 Render replica splits counters per instance, weakening brute-force protection.
- **Business Impact:** False-positive lockouts on shared IPs or reduced rate-limit effectiveness when horizontally scaled.
- **Remediation:** Separate buckets (`login`/`register`, `refresh`, `change-password`, guest lookup/order creation), raise the `refresh` budget appropriately, add rate limiting to `change-password` and guest lookup, and move to a shared store (e.g., Redis) before scaling past 1 Render instance.
- **Required Tests:** Verification tests confirming independent bucket exhaustion without blocking unrelated routes.

#### `DEP-002` — Production `react-router` / `react-router-dom` `6.30.6` Advisories in Both Frontends
- **Severity:** MEDIUM | **Category:** Supply Chain / Frontend Security | **Blocker:** No
- **Location:** `apps/storefront/package.json` & `package-lock.json`; `apps/admin/package.json` & `package-lock.json`
- **Evidence:** Live `npm audit --omit=dev` reports **2 vulnerabilities (1 high, 1 moderate)** in each frontend: `react-router@6.30.6` (high: open redirect via backslash in `<Link>`/`useNavigate`, CVE-2025-68470 bypass; open redirect via tab in `redirect()`; ReDoS in `matchPath`/`matchRoutes`; SSR `deserializeErrors()` constructor injection — N/A for client-only SPAs) and `react-router-dom@6.30.6` (moderate). Fix requires `react-router-dom@7.18.8` (SemVer major).
- **Business Impact:** Open-redirect risk if any untrusted input ever reaches navigation targets; low immediate exposure while navigation targets remain hardcoded/internal.
- **Remediation:** Plan a staged upgrade to `react-router-dom@7.x` across both SPAs, ensuring no user-controlled strings are passed unvalidated to `navigate()` or `<Link to=...>`.
- **Required Tests:** Full storefront (`62+`) and admin (`45+`) test suites, production builds, and clean `npm audit --omit=dev`.

#### `SEC-002` — Cookie-Authenticated `/refresh` and `/logout` Allow Missing `Origin` Header
- **Severity:** MEDIUM | **Category:** CSRF Defense-in-Depth | **Blocker:** No (mitigated once same-site `SameSite=Lax` is enforced)
- **Location:** `server/src/modules/auth/auth.controller.js:25-32` (`assertAllowedOriginIfPresent`)
- **Evidence:** `if (!origin) return;` bypasses the Origin allowlist check when no `Origin` header is present. No custom anti-CSRF header is required on `/refresh` or `/logout`.
- **Business Impact:** Relying solely on `SameSite=Lax` reduces defense-in-depth if cookie policy ever changes.
- **Remediation:** Require either an allowed `Origin` / same-site `Sec-Fetch-Site` header or a custom request header (e.g., `X-Requested-With: fetch`) on browser cookie-authenticated endpoints (`/refresh`, `/logout`), keeping non-browser test clients cleanly supported via test helper headers.
- **Required Tests:** Tests confirming disallowed `Origin` is `403` and missing Origin/custom header is rejected on cookie mutations (per chosen contract).

#### `SCHED-001` — Single-Process In-Memory Scheduler Lacks Distributed Leader Lease
- **Severity:** MEDIUM | **Category:** Horizontal Scaling | **Blocker:** No (safe on 1 Render instance)
- **Location:** `server/src/jobs/scheduler.js:19-22`
- **Evidence:** In-memory `setInterval` with local `activeRun` overlap guard; comments explicitly note polling should run on one instance (`RECONCILIATION_ENABLED=false` on secondaries).
- **Failure Scenario:** Scaling Render to ≥2 instances with default `RECONCILIATION_ENABLED=true` causes every replica to poll Razorpay `orders.all`/`fetchPayments` simultaneously, risking provider rate limits (429s).
- **Business Impact:** Duplicate API polling and possible Razorpay throttling during multi-replica scaling.
- **Remediation:** Enforce `RECONCILIATION_ENABLED=false` on secondary instances in Render docs/blueprints, or add a MongoDB leader-lease lock document before scaling beyond 1 instance.
- **Required Tests:** Documented scaling runbook; if leader lease is added, test concurrent scheduler triggers run polling once per cycle.

---

### Low

#### `LOG-001` — Pino Redaction List Omits Guest Tokens, Provider Secrets, and Contact PII
- **Severity:** LOW | **Category:** Logging Hygiene | **Blocker:** No
- **Location:** `server/src/config/logger.js:3-25`
- **Evidence:** `redactPaths` covers auth headers, cookies, passwords, JWTs, `emailApiKey`, and `x-razorpay-signature`, but omits `guestAccessToken`, `guestAccessTokenHash`, `razorpayKeySecret`, `razorpayWebhookSecret`, `cloudinaryApiSecret`, `email`, and `phone` (and nested `*.guestAccessToken`, etc.). Current grep across `server/src` found zero `console.log` leaks of guest tokens.
- **Remediation:** Expand `redactPaths` to cover guest tokens, provider secrets, and contact PII defensively against future edits.

#### `USER-001` — `updateCustomerStatus()` Revokes Tokens Outside a MongoDB Transaction
- **Severity:** LOW | **Category:** Transaction Hygiene | **Blocker:** No
- **Location:** `server/src/modules/users/user.service.js:48-66`
- **Evidence:** Deactivates `User` first, then calls `RefreshToken.updateMany(...)` separately. Low practical impact because both `authenticate` (`auth.js:36`) and `refresh` re-verify `user.isActive`.
- **Remediation:** Wrap both writes in one MongoDB transaction for consistency with `changePassword()`.

#### `DEPLOY-003` — `trust proxy` and Error-Detail Gating Check Only `env.isProduction` (Excluding `staging`)
- **Severity:** LOW | **Category:** Staging / Proxy Fidelity | **Blocker:** No
- **Location:** `server/src/app.js:19` (`app.set('trust proxy', env.isProduction ? 1 : false)`); `server/src/modules/media/media.service.js:535` (`env.isProduction ? undefined : [{ reason: err?.message || 'Cloudinary delete error' }]`)
- **Evidence:** When `NODE_ENV=staging`, `isProduction` is `false` — disabling `trust proxy` (breaking IP rate limiting behind Render's proxy), disabling `secure` cookies (`auth.controller.js:11`), and returning raw Cloudinary `err.message` strings. Also, if production adds Cloudflare in front of Render (2 hops), `trust proxy: 1` will trust the wrong client IP.
- **Remediation:** Gate proxy trust, `secure` cookies, and error-detail suppression on `isDeployed` (`production || staging`) or an explicit `TRUST_PROXY_HOPS` numeric env var matching the exact Render/CDN hop count.

#### `FE-001` — Guest Order Tokens in `sessionStorage` and No Frontend CSP / Security Headers
- **Severity:** LOW | **Category:** Frontend Hardening | **Blocker:** No
- **Location:** `apps/storefront/src/features/checkout/guestOrderStorage.js:1-13`; missing `vercel.json` headers on both SPAs
- **Evidence:** `sessionStorage` is explicitly documented as a tab-scoped trade-off (`cosmetics_guest_orders_v1`), mitigated by React escaping and absence of XSS sinks — however, neither Vercel SPA currently defines `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, or `Referrer-Policy` headers (Helmet only protects backend API responses).
- **Remediation:** Add strict security headers in `vercel.json` for both SPAs (CSP permitting `'self'`, configured API origin, `https://checkout.razorpay.com`, `https://api.razorpay.com`, `https://res.cloudinary.com`, and Google Fonts if used; `frame-ancestors 'none'`; `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`).

#### `DEP-003` — Dev-Only Dependency Vulnerabilities Across All Three Packages
- **Severity:** LOW | **Category:** Dev Tooling Hygiene | **Blocker:** No
- **Location:** `server/`, `apps/storefront/`, `apps/admin/` (`package-lock.json`)
- **Evidence:** Full `npm audit` (including `devDependencies`) adds advisories in `mongodb-memory-server`, `mongodb-memory-server-core`, `vitest`, `tinypool`, `vite`, `@vitest/mocker`, `esbuild`, `vite-node`, `jsdom`, and `parse5`. None of these packages ship in the backend production runtime or Vite browser bundles.
- **Remediation:** Schedule upgrades during post-launch maintenance windows (`vitest` / `vite` / `jsdom` / `mongodb-memory-server`).

---

### Informational

#### `DOC-001` — Minor Documentation Drift, Password Reuse, Seed Guardrails, and Repo Archive Hygiene
- **Severity:** INFORMATIONAL | **Category:** Hygiene & Parity | **Blocker:** No
- **Evidence:**
  1. `docs/API_DESIGN.md:139` documents `POST /orders/guest/resend-link`, which is not implemented in `server/src/modules/orders/order.routes.js`. Either implement or mark deferred/out-of-scope.
  2. `server/src/modules/auth/auth.service.js:295-329` (`changePassword`) does not reject reusing the current password.
  3. `server/src/scripts/seedAdmin.js:12` enforces `password.length >= 8`; recommend raising minimum to `12+` characters and requiring explicit confirmation before running against production.
  4. Repo root contains nine historical zip archives (`cosmetics-store-phase-5a.zip` through `cosmetics-store-phase-5f.zip`). Exclude them from CI/deploy build contexts or archive externally.
  5. `server/package.json` `"start": "node src/server.js"` has no pre-flight index check (covered by `DB-001`).

---

## 4. Positive Findings (Verified Controls)

- **Token & Session Security:** Access JWTs stay strictly in memory across both frontends (no JWT in `localStorage`/`sessionStorage`). Refresh tokens are 48-byte opaque `base64url` strings stored strictly as SHA-256 hashes. Refresh rotation (with reuse detection and family-wide revocation) and password change + global session revocation run inside atomic MongoDB transactions.
- **Webhook & Payment Integrity:** `razorpayWebhookRoutes` uses `express.raw()` mounted *before* `express.json()` and *outside* `apiRateLimiter()` (`server/src/app.js:49`), verifying HMAC-SHA256 with `RAZORPAY_WEBHOOK_SECRET` and constant-time comparison. Browser Razorpay callbacks never mark orders `PAID` or commit stock. Refunds never auto-retry on ambiguous outcomes and enforce strict full-field provider response and reconciliation validation.
- **Lease-Fenced Concurrency:** Unique fencing tokens protect webhook claims, Razorpay initiation leases (with orphan provider order preservation), notification worker claims (with `$expr: { $lt: ['$attemptCount', '$maxAttempts'] }` and `failExhaustedNotifications()`), and media deletion claims (`deleteToken`).
- **Inventory & Accounting Rigor:** All currency values use integer paise; order item snapshots are immutable; `inventory_transactions` enforces append-only guards across document, query, and `bulkWrite` APIs; multi-item reservations sort by `variantId` and use atomic `$expr` anti-overselling checks; `COLLECTED` is terminal.
- **Media Upload Hardening:** Multer `memoryStorage()` only (no disk writes), strict 5 MB limit, MIME + magic-byte cross-check, SVG rejection, and full-pixel Sharp decoding (6000 px / 25 MP decompression-bomb limit), plus server-controlled `env/purpose/id` Cloudinary paths and URL origin validation.
- **Guest Privacy & Input Safety:** Guest order lookup uses header-only `X-Guest-Token` (removed from query string, allowed in CORS), tokens are never stored plaintext in MongoDB or logged via `console.log`, and `checkoutIdempotencyStorage` stores only SHA-256 fingerprint digests. Static scan found **zero** occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `eval(`, or `new Function` in either frontend. Email templates escape dynamic HTML fields.
- **API Hardening & Lifecycle:** Helmet enabled, `x-powered-by` disabled, exact-origin CORS allowlist with credentials, `100kb` JSON body limit, recursive `$`/`.` key rejection before strict Zod parsing, `.gitignore` correctly ignores `.env` / `.env.*`, fail-fast replica-set transaction verification on startup (`db.js:8-35`), and graceful shutdown awaits active reconciliation cycle completion before disconnecting MongoDB (`server.js:13-42`).
- **Verification Baseline:** All **254 automated tests (46 test files)** and both production Vite builds pass cleanly (see §5).

---

## 5. Test, Build, and Audit Results

All commands were executed live during Phase 6A in read-only mode (zero files edited).

### 5.1 Test Suites & Production Builds

| Package | Command | Exit | Result |
|---|---|---:|---|
| `server` | `npm test` | `0` | **17 / 17** test files passed · **147 / 147** tests passed · `108.54s` |
| `apps/storefront` | `npm test` | `0` | **19 / 19** test files passed · **62 / 62** tests passed · `23.20s` |
| `apps/storefront` | `npm run build` | `0` | Vite `v6.4.6` · `1647` modules · `8.51s` · `dist/index.html` `0.98 kB` (gzip `0.53 kB`), `index-ROszd0V8.css` `28.05 kB` (gzip `5.91 kB`), `index-CoWe4RNq.js` `386.75 kB` (gzip `111.91 kB`) |
| `apps/admin` | `npm test` | `0` | **10 / 10** test files passed · **45 / 45** tests passed · `20.67s` |
| `apps/admin` | `npm run build` | `0` | Vite `v6.4.6` · `1642` modules · `8.70s` · `dist/index.html` `0.88 kB` (gzip `0.48 kB`), `index-CtwhnfCr.css` `23.87 kB` (gzip `5.21 kB`), `index-BUi-9EyY.js` `474.24 kB` (gzip `125.42 kB`) |

**Totals:** **46 / 46 test files passed · 254 / 254 tests passed · 0 failed · 2 / 2 production builds succeeded.**

### 5.2 Dependency Security Audits (`npm audit`)

`npm audit` returned exit code `1` due to reported advisories; exact counts are separated below between production runtime (`--omit=dev`) and full (including dev-only tooling):

| Package | Scope | Critical | High | Moderate | Total | Key Packages |
|---|---|---:|---:|---:|---:|---|
| `server` | `--omit=dev` (runtime) | **2** | **1** | 0 | **3** | `mongodb 6.22.0` (C), `mongoose 8.24.15` (C), `zod 3.25.76` (H) |
| `server` | Full (incl. dev) | 7 | 1 | 3 | 11 | Adds dev-only `mongodb-memory-server`, `mongodb-memory-server-core`, `vitest`, `tinypool`, `vite`, `@vitest/mocker`, `esbuild`, `vite-node` |
| `apps/storefront` | `--omit=dev` (runtime) | 0 | **1** | **1** | **2** | `react-router 6.30.6` (H), `react-router-dom 6.30.6` (M) |
| `apps/storefront` | Full (incl. dev) | 3 | 3 | 4 | 10 | Adds dev-only `jsdom`, `parse5`, `vitest`, `tinypool`, `vite`, `@vitest/mocker`, `esbuild`, `vite-node` |
| `apps/admin` | `--omit=dev` (runtime) | 0 | **1** | **1** | **2** | `react-router 6.30.6` (H), `react-router-dom 6.30.6` (M) |
| `apps/admin` | Full (incl. dev) | 3 | 3 | 4 | 10 | Adds dev-only `jsdom`, `parse5`, `vitest`, `tinypool`, `vite`, `@vitest/mocker`, `esbuild`, `vite-node` |

**Notable Installed Runtime Versions:** Node runtime `v22.15.0` (`engines: >=20.0.0` in all 3 packages); `server`: `mongoose 8.24.15`, `mongodb 6.22.0`, `zod 3.25.76`, `express 4.22.3`, `helmet 8.3.1`, `razorpay 2.9.9`, `cloudinary 2.12.1`, `sharp 0.35.6`, `multer 2.5.0`, `jsonwebtoken 9.0.3`, `bcryptjs 2.4.3`, `express-rate-limit 7.5.1`; frontends: `react 18.3.1`, `react-router 6.30.6`, `react-router-dom 6.30.6`, `vite 6.4.6` (dev).

---

## 6. Deployment Readiness Checklist

- [ ] **Backend (Render):** Custom domain `api.<domain>`, Node 22 runtime, `npm run start`, health probe configured, `TRUST_PROXY_HOPS` verified, `RECONCILIATION_ENABLED=true` on exactly 1 replica (`false` on any secondaries), production env guards active (`DEPLOY-002`, `DEPLOY-003`, `SCHED-001`).
- [ ] **Storefront (Vercel):** Root directory `apps/storefront`, `vercel.json` SPA rewrite + CSP/security headers (`DEPLOY-001`, `FE-001`), custom domain `shop.<domain>`, `VITE_API_BASE_URL=https://api.<domain>/api/v1`.
- [ ] **Admin (Vercel):** Root directory `apps/admin`, `vercel.json` SPA rewrite + CSP/security headers (`DEPLOY-001`, `FE-001`), custom domain `admin.<domain>`, `VITE_API_BASE_URL=https://api.<domain>/api/v1`.
- [ ] **MongoDB Atlas:** Replica set cluster (M10+ recommended), least-privilege app DB user, IP allowlist, TLS + `mongodb+srv://`, **all indexes synced via `db:sync-indexes` before traffic (`DB-001`)**, continuous backups enabled, restore drill executed.
- [ ] **Cloudinary:** Production `prod/` folder scoping confirmed, API secret stored only in Render, unused asset/deletion monitoring (`MEDIA-001`, `MEDIA-002`).
- [ ] **Razorpay:** Test Mode end-to-end verified on staging first; Live Mode KYC approved; live keys set only in Render; live webhook pointing to `https://api.<domain>/api/v1/webhooks/razorpay` with matching `RAZORPAY_WEBHOOK_SECRET`; refund + orphan webhook events subscribed; `PAY-001` and `PAY-002` fixed.
- [ ] **Email (Resend):** Domain verified with SPF/DKIM/DMARC DNS records; `EMAIL_ENABLED=true`; `EMAIL_FROM_ADDRESS` verified; test order/pickup/refund emails delivered cleanly out of spam.
- [ ] **Secrets & Env:** Unique 48-byte random secrets for `JWT_ACCESS_SECRET` and `GUEST_TOKEN_SECRET`; zero secrets in Vercel `VITE_*` vars; no live `.env` committed; admin seeded with strong password (`>=12` chars) then `ADMIN_SEED_*` removed from Render env.
- [ ] **HTTPS, Cookies & CORS:** All 3 origins under same registrable domain (`SameSite=Lax`, `Secure`, `HttpOnly`), distinct storefront/admin refresh cookies (`AUTH-001`, `AUTH-002`), exact CORS origins (no wildcards), cross-browser verification.
- [ ] **Monitoring & Alerting:** Centralized log ingestion, error tracking (e.g., Sentry), uptime checks on health probe + storefront + admin, alerts on `5xx` spikes, `needsManualReview=true`, stuck `DELETING` media, `UNKNOWN_PENDING_RECONCILIATION` payments/refunds, and `FAILED` / exhausted notifications.
- [ ] **Backups & Rollback:** Verified Atlas restore test, Render previous-deploy rollback tested, Vercel instant rollback confirmed, documented incident runbook for Razorpay webhook replay and refund reconciliation.

---

## 7. Environment Variable Matrix

Names only — **no secret values recorded**. Derived strictly from `server/.env.example`, `apps/storefront/.env.example`, and `apps/admin/.env.example`.

### Backend (`server`)

| Variable | Classification | Production Notes |
|---|---|---|
| `NODE_ENV` | Runtime | Set to `production` (or `staging` on staging). |
| `PORT` | Runtime | Assigned by Render. |
| `LOG_LEVEL` | Runtime | Recommend `info`. |
| `MONGODB_URI` | **Secret** | Atlas replica-set `mongodb+srv://` URI (least-privilege user). |
| `JWT_ACCESS_SECRET` | **Secret** | Unique random string (`>= 32` chars; recommend 48+ bytes hex). |
| `GUEST_TOKEN_SECRET` | **Secret** | Separate random string (`>= 32` chars); rotation breaks idempotent retry token recovery. |
| `JWT_ACCESS_EXPIRES_IN` | Runtime | e.g., `15m`. |
| `REFRESH_TOKEN_TTL_DAYS` | Runtime | Default `7`. |
| `REFRESH_COOKIE_NAME` | Runtime | Replace with distinct per-app cookie names per `AUTH-001`. |
| `BCRYPT_ROUNDS` | Runtime | Recommend `12` in production (`>= 10` enforced once `DEPLOY-002` lands). |
| `STOREFRONT_ORIGIN` | Config | Exact `https://shop.<domain>` origin (no trailing slash). |
| `ADMIN_ORIGIN` | Config | Exact `https://admin.<domain>` origin (no trailing slash). |
| `ONLINE_RESERVATION_TTL_MINUTES` | Config | Default `15`. |
| `PICKUP_RESERVATION_TTL_HOURS` | Config | Default `24`. |
| `MAX_ACTIVE_GUEST_PICKUP_ORDERS` | Config | Default `2` (extend cap to registered customers per `SEC-001`). |
| `RATE_LIMIT_WINDOW_MS` | Config | Default `900000` (15 min). |
| `RATE_LIMIT_MAX` | Config | Default `200`. |
| `AUTH_RATE_LIMIT_MAX` | Config | Default `15` (split auth buckets per `RATE-001`). |
| `CLOUDINARY_CLOUD_NAME` | Config | Production Cloudinary cloud name. |
| `CLOUDINARY_API_KEY` | **Secret** | Backend-only. |
| `CLOUDINARY_API_SECRET` | **Secret** | Backend-only. |
| `RAZORPAY_KEY_ID` | Config | `rzp_test_*` in staging, `rzp_live_*` in production. |
| `RAZORPAY_KEY_SECRET` | **Secret** | Backend-only. |
| `RAZORPAY_WEBHOOK_SECRET` | **Secret** | Backend-only; must match Razorpay dashboard webhook secret. |
| `RECONCILIATION_ENABLED` | Runtime | `true` on primary replica only; `false` on additional replicas. |
| `RECONCILIATION_INTERVAL_MS` | Runtime | Default `60000`. |
| `RECONCILIATION_BATCH_SIZE` | Runtime | Default `20`. |
| `EMAIL_ENABLED` | Runtime | `true` in production once Resend domain is verified. |
| `EMAIL_PROVIDER` | Runtime | `resend`. |
| `EMAIL_API_KEY` | **Secret** | Required when `EMAIL_ENABLED=true`. |
| `EMAIL_FROM_ADDRESS` | Config | Verified sender email address. |
| `EMAIL_FROM_NAME` | Config | Public sender display name. |
| `STORE_PUBLIC_NAME` | Config | Store name for email templates. |
| `STORE_PICKUP_ADDRESS` | Config | Physical store pickup address. |
| `STORE_CONTACT_EMAIL` | Config | Customer support email. |
| `STORE_CONTACT_PHONE` | Config | Customer support phone. |
| `EMAIL_MAX_ATTEMPTS` | Runtime | Default `5`. |
| `EMAIL_TIMEOUT_MS` | Runtime | Default `10000`. |
| `ADMIN_SEED_NAME` | One-time CLI | Used only during `npm run seed:admin`; do not leave persisted if unneeded. |
| `ADMIN_SEED_EMAIL` | One-time CLI | Used only during `npm run seed:admin`. |
| `ADMIN_SEED_PASSWORD` | **Secret** (One-time CLI) | Remove from platform env immediately after initial seeding. |

### Storefront (`apps/storefront`) — Public Build-Time Only

| Variable | Classification | Production Notes |
|---|---|---|
| `VITE_API_BASE_URL` | Public | `https://api.<domain>/api/v1` (must match `STOREFRONT_ORIGIN`). |
| `VITE_STORE_NAME` | Public | Display name. |
| `VITE_STORE_PICKUP_LABEL` | Public | In-store pickup disclosure label. |

### Admin (`apps/admin`) — Public Build-Time Only

| Variable | Classification | Production Notes |
|---|---|---|
| `VITE_API_BASE_URL` | Public | `https://api.<domain>/api/v1` (must match `ADMIN_ORIGIN`). |
| `VITE_STORE_NAME` | Public | Display name. |

*Never place Razorpay secrets, Cloudinary secrets, JWT secrets, MongoDB URIs, or email API keys in any `VITE_*` variable.*

---

## 8. Remediation Roadmap (Proposed Phase 6B)

| Milestone | Priority | Findings Addressed | Key Dependencies / Exit Criteria |
|---|---|---|---|
| **6B.1 — Critical Correctness & Abuse Fixes** | P0 (Immediate) | `DB-001`, `PAY-001`, `SEC-001`, `DEPLOY-002` | Index-sync script verified on clean DB with `autoIndex: false`; `refundRequestedBy` tested over HTTP; registered-customer `PAY_AT_STORE` cap enforced; production `env.js` guards active. |
| **6B.2 — Cross-App Session Isolation & Hosting Config** | P0 (Immediate) | `AUTH-001`, `AUTH-002`, `DEPLOY-001`, `DEPLOY-003`, `FE-001` | Distinct storefront/admin refresh cookies & paths; `vercel.json` rewrites + CSP/security headers added to both SPAs; `isDeployed` / `TRUST_PROXY_HOPS` gating fixed; custom subdomain architecture confirmed. |
| **6B.3 — Dependency Remediation & Defense-in-Depth** | P1 | `DEP-001`, `DEP-002`, `RATE-001`, `SEC-002`, `PAY-002`, `LOG-001`, `USER-001` | `mongoose`/`mongodb` & `zod` upgraded (or documented compensating plan approved); `react-router-dom` upgrade scheduled/executed; Razorpay request timeout set `< INITIATION_LEASE_MS`; auth rate-limit buckets split; redaction expanded; CSRF custom header added. |
| **6B.4 — Operational Completeness & Phase 5F Follow-Ups** | P2 | `MEDIA-001`, `MEDIA-002`, `ORDER-001`, `SCHED-001`, `DOC-001`, `DEP-003` | `reconcileDeletingMediaAssets()` job; `GET /api/v1/admin/media`; admin-only provider/orphan/refund fields in order detail DTO; multi-instance scheduler runbook/lease; doc parity & dev-dep refresh. |
| **6B.5 — Staging Dry-Run & Launch Gate** | P0 (Pre-Live) | External checklist (§6) | Complete staging deploy on custom subdomains (`shop`, `admin`, `api`), run `db:sync-indexes`, seed admin, verify Razorpay test-mode payment + webhook + refund + email delivery + Atlas backup restore drill + cross-browser cookies, then re-issue Go/No-Go. |

---

## 9. Production Go/No-Go Decision

**Decision: `HOLD`**

Production deployment is **blocked** until all eight blocking findings are resolved and verified:

1. `DB-001` — Idempotent index-sync script + startup verification for `autoIndex: false`.
2. `AUTH-001` — Distinct storefront and admin refresh cookie names/paths.
3. `AUTH-002` — Same-site custom subdomains (`shop.`, `admin.`, `api.`) verified across browsers.
4. `PAY-001` — `refundRequestedBy` fixed to read `adminUser.id` with HTTP regression tests.
5. `DEP-001` — `server` runtime `mongodb` / `mongoose` / `zod` advisories resolved (or formally risk-accepted with upgrade date).
6. `DEPLOY-001` — `vercel.json` SPA rewrites deployed for both `apps/storefront` and `apps/admin`.
7. `DEPLOY-002` — Production `env.js` sanity guards active.
8. `SEC-001` — Active `PAY_AT_STORE` reservation cap enforced for registered customers.

Once 6B.1, 6B.2, `DEP-001` disposition, and the 6B.5 staging dry-run checklist pass without regressions, the decision can be elevated from **HOLD** to **GO**.
