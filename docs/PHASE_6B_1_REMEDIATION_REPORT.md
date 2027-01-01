# Phase 6B.1 — Critical Production Blocker Remediation Report

**Phase:** 6B.1 (Controlled Security & Reliability Remediation)  
**Date:** 2026-12-31  
**Status:** Complete — awaiting review (Phase 6B.2 **not** started)

---

## 1. Summary of Blockers and Root Causes

| ID | Severity | Status | Root Cause |
|---|---|---|---|
| `DB-001` | CRITICAL | **COMPLETE** | `server/src/config/db.js` sets `autoIndex: false` when `NODE_ENV === 'production'`, but the repository had no explicit index initialization mechanism, model registry, or readiness gate for indexes. A fresh Atlas production database would boot without unique, partial-unique, sparse-unique, collation, or TTL indexes. |
| `PAY-001` | HIGH | **COMPLETE** | `server/src/middleware/auth.js` populates `req.user` with `id` (string), not `_id`. `server/src/modules/payments/refund.service.js` wrote `adminUser._id` on both accepted-payment and orphan-payment refund paths, leaving `refundRequestedBy` unset (`null`/`undefined`) on every HTTP refund request. |
| `SEC-001` | HIGH | **COMPLETE** | `server/src/modules/orders/order.service.js` enforced `maxActiveGuestPickupOrders` only when `isGuestOrder === true`. Registered customers had no active `PAY_AT_STORE` pickup reservation cap, and the guest cap relied on a snapshot `countDocuments()` without a shared-document write lock against concurrent write-skew. |
| `DEPLOY-002` | HIGH | **COMPLETE** | `server/src/config/env.js` validated syntax only. `NODE_ENV=production` could boot silently with `http://` or `localhost` frontend origins, loopback `MONGODB_URI`, `rzp_test_*` keys, `BCRYPT_ROUNDS=4`, `EMAIL_ENABLED=false`, placeholder email keys, or identical `JWT_ACCESS_SECRET` and `GUEST_TOKEN_SECRET`. |

---

## 2. Exact Files Changed and Created

### New Files
- `server/src/config/indexes.js` — Deterministic registry of all 15 Mongoose models and sequential non-destructive `ensureDatabaseIndexes()` using `model.createIndexes()`.
- `server/src/scripts/ensureIndexes.js` — Standalone CLI entry point (`npm run db:ensure-indexes`) for pre-deploy or manual Atlas index initialization.
- `server/tests/env.test.js` — 24 unit tests covering `DEPLOY-002` production, staging, and development validation plus secret-leak guards.
- `server/tests/pickupLimits.test.js` — 4 integration and concurrency tests covering `SEC-001` (registered customer cap, guest cap, legacy settings compatibility, inactive/online order exclusions, and 5-way concurrent race safety).
- `docs/PHASE_6B_1_REMEDIATION_REPORT.md` — This report.

### Modified Files
- `server/package.json` — Added `"db:ensure-indexes": "node src/scripts/ensureIndexes.js"`.
- `server/src/config/db.js` — Added `indexesReady` tracking (`areIndexesReady()`, `setIndexesReady()`); starts `false` in production (`autoIndex === false`) until `ensureDatabaseIndexes()` succeeds; resets on disconnect or failure.
- `server/src/routes/health.routes.js` — Updated `GET /ready` to require both `mongoose.connection.readyState === 1` and `areIndexesReady()`, returning HTTP `503` with `indexes: 'not_ready'` when indexes are not initialized.
- `server/src/server.js` — Calls `await ensureDatabaseIndexes()` after `connectDB(env.MONGODB_URI)` and before `ensureDefaultSettings()` and `server.listen(env.PORT)`.
- `server/src/scripts/seedAdmin.js` — Calls `await ensureDatabaseIndexes()` before creating the initial admin account.
- `server/src/config/env.js` — Added `MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS` (default `2`, int `1..20`), loopback/local host checks, safe MongoDB host parser (never logs/echoes URI or password), and strict production-only `.superRefine()` rules.
- `server/.env.example` — Added `MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS=2` and documented production validation rules vs. staging/development plus `npm run db:ensure-indexes`.
- `server/src/modules/payments/refund.service.js` — Added strict `resolveRefundActorId(adminUser)` validating `adminUser.id` as a 24-hex ObjectId before Transaction 1; persists `actorId` on both orphan (`orphanPaymentDetails.$.refundRequestedBy`) and accepted (`refundRequestedBy`) refund paths.
- `server/src/modules/users/user.model.js` — Added hidden internal `_pickupGuardVersion` counter (`default: 0, select: false`) for transactional locking on registered-customer `PAY_AT_STORE` checkouts.
- `server/src/modules/orders/order.model.js` — Added compound index `{ userId: 1, paymentMethod: 1, orderStatus: 1, reservationStatus: 1 }`.
- `server/src/modules/settings/storeSetting.model.js` — Added `maxActiveCustomerPickupOrders` (`Number`, required, `min: 1`, `max: 20`, `default: 2`).
- `server/src/modules/settings/settings.validation.js` — Added optional `maxActiveCustomerPickupOrders` (`z.number().int().min(1).max(20).optional()`).
- `server/src/modules/settings/settings.service.js` — Seeds `maxActiveCustomerPickupOrders` in `$setOnInsert` from `env.MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS` and falls back cleanly on read when absent on legacy documents.
- `server/src/modules/orders/order.service.js` — Enforces `maxActiveCustomerPickupOrders` for registered customers and `maxActiveGuestPickupOrders` for guests inside the checkout transaction using shared-document write locks (`User._pickupGuardVersion` for registered accounts; pre-ensured, SHA-256-hashed, sorted `Counter` guard docs for guests). Filters strictly on `ACTIVE_PICKUP_ORDER_STATUSES` (`CONFIRMED`, `PACKING`, `READY_FOR_PICKUP`) **and** `reservationStatus: 'RESERVED'`.
- `server/tests/setup.js` — Sets `MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS = '2'` in `applyTestEnv()`.
- `server/tests/db.test.js` — Added `DB-001` integration test with `autoIndex: false` verifying `/ready` `503 -> 200`, all 15 models, non-destructive preservation of a custom index, compound/partial/sparse/TTL indexes, duplicate rejection (`11000`), and failure reversion to `503`.
- `server/tests/refunds.test.js` — Added HTTP assertions confirming `refundRequestedBy` equals `admin.user._id` for both accepted-payment and orphan-payment refunds, plus invalid-actor rejection test.
- `docs/IMPLEMENTATION_ROADMAP.md` — Marked only `DB-001`, `PAY-001`, `SEC-001`, and `DEPLOY-002` complete under Phase 6B.1.

No frontend files (`apps/storefront`, `apps/admin`), lockfiles, or dependency versions were modified.

---

## 3. Technical Implementation Details

### `DB-001` — Non-Destructive Index Initialization
- `server/src/config/indexes.js` explicitly imports and freezes all 15 models (`User`, `RefreshToken`, `Category`, `Brand`, `Product`, `ProductVariant`, `MediaAsset`, `InventoryTransaction`, `Cart`, `Counter`, `Order`, `Payment`, `WebhookEvent`, `Notification`, `StoreSetting`).
- `ensureDatabaseIndexes()` iterates sequentially (`for...of`) and calls `await model.createIndexes()` — **never** `syncIndexes()`, so existing custom/manual Atlas indexes are never dropped.
- Readiness tracking in `db.js` keeps `areIndexesReady() === false` whenever `NODE_ENV === 'production'` until all 15 `createIndexes()` calls succeed. Any error reverts readiness to `false`, logs completed models and error message, and rethrows so `server.js` exits with code `1` before calling `server.listen()`.

### `PAY-001` — Refund Actor Attribution
- `resolveRefundActorId(adminUser)` runs before opening Transaction 1. It strictly reads `adminUser?.id`, validates 24-hex ObjectId format (`/^[a-f0-9]{24}$/i`), and converts it to `mongoose.Types.ObjectId`. Missing/malformed identifiers throw `AppError('AUTH_INVALID_USER', ..., 401)` without mutating database state or invoking Razorpay.
- Both `orphanPaymentDetails.$.refundRequestedBy` and top-level `refundRequestedBy` now write `actorId`.
- Existing admin-only authorization, idempotency, state transitions, and reconciliation logic are unchanged.

### `SEC-001` — Active `PAY_AT_STORE` Reservation Caps & Write-Skew Protection
- **Active states counted:** `paymentMethod: 'PAY_AT_STORE'`, `orderStatus: { $in: ['CONFIRMED', 'PACKING', 'READY_FOR_PICKUP'] }`, and `reservationStatus: 'RESERVED'`. `RAZORPAY`, `EXPIRED`, `CANCELLED`, and `COLLECTED` orders never consume the cap.
- **Registered-customer scope:** `isGuestOrder: false`, `userId: authUser.id`. Locked inside the checkout transaction via `User.findOneAndUpdate({ _id: authUser.id, isActive: true }, { $inc: { _pickupGuardVersion: 1 } }, { new: true, session: dbSession })` (also guards against concurrent account deactivation). Exceeding the cap throws HTTP `429 CUSTOMER_PICKUP_LIMIT_REACHED`.
- **Guest scope:** `isGuestOrder: true`, matching `customerSnapshot.email` or `customerSnapshot.phone`. Locked inside the checkout transaction via sorted `Counter` guard docs keyed by SHA-256 hashes (`guest_pickup_guard:email:<sha256>`, `guest_pickup_guard:phone:<sha256>` — no raw PII stored in `counters`). Guard docs are idempotently pre-ensured outside the transaction (tolerating concurrent `11000` inserts) so in-transaction locks serialize via MongoDB `WriteConflict` without first-time upsert `E11000` failures. Exceeding the cap throws HTTP `429 GUEST_PICKUP_LIMIT_REACHED`.
- **Idempotent replay compatibility:** Idempotency lookup runs before the cap check, so retrying an identical `Idempotency-Key` still returns `200` even when the customer is now at the cap.

### `DEPLOY-002` — Production Environment Validation
- Strict rules apply **only when `NODE_ENV === 'production'`**, preserving flexibility for `development`, `test`, and `staging` (where Razorpay test keys and `EMAIL_ENABLED=false` are often intentional).
- `parseMongoHosts()` parses `mongodb://` and `mongodb+srv://` URIs (handling userinfo `@`, multi-host lists, and IPv6 `[::1]`) without throwing or echoing credentials/URIs into error messages.
- Zod error reporting formats `${path}: ${message}` only, never logging secret values.

---

## 4. Database Index Initialization & Deployment Instructions

### On a Clean Production MongoDB Atlas Database
1. Provision the Atlas replica-set cluster, least-privilege app DB user, and IP allowlist.
2. Run index initialization explicitly (recommended pre-deploy step):
   ```powershell
   Set-Location server
   npm run db:ensure-indexes
   ```
3. Seed the initial admin account (also calls `ensureDatabaseIndexes()` safely):
   ```powershell
   npm run seed:admin
   ```
4. Remove `ADMIN_SEED_NAME`, `ADMIN_SEED_EMAIL`, and `ADMIN_SEED_PASSWORD` from the runtime environment after seeding.
5. Start the API (`npm start`). `bootstrap()` connects to MongoDB, verifies replica-set transaction support, runs idempotent `ensureDatabaseIndexes()`, ensures default `store_settings`, and only then begins listening.

### On an Existing MongoDB Atlas Database
1. Verify existing data has no duplicates on newly added or existing unique keys (especially `users.email`, `brands.name` case-insensitive collation, `orders.{idempotencyScope,idempotencyKey}`, `webhook_events.{provider,eventId}`, `payments.*`, `media_assets.publicId`, `notifications.idempotencyKey`, and `inventory_transactions` partial unique `INITIAL_STOCK`).
2. Run `npm run db:ensure-indexes`. Existing matching indexes are skipped idempotently; custom non-schema indexes are preserved; the new compound index `{ userId: 1, paymentMethod: 1, orderStatus: 1, reservationStatus: 1 }` on `orders` is created non-destructively.
3. If an existing index has conflicting options (e.g., an older non-unique index on a unique field), `createIndexes()` will fail fast and `/ready` will remain `503` — resolve the conflict manually with an explicit DBA migration rather than using destructive `syncIndexes()`.
4. Deploy the backend and verify `GET /ready` returns HTTP `200` with `"database": "connected"` and `"indexes": "ready"`.

---

## 5. Store-Settings Compatibility Decision (`SEC-001`)

**Chosen approach:** Additive separate setting `maxActiveCustomerPickupOrders` (default `2`, range `1–20`), seeded from optional env var `MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS` (default `2`).

**Why:**
- Preserves the exact meaning, name, validation, and contract of `maxActiveGuestPickupOrders`.
- Zero breaking changes to `apps/admin/src/pages/SettingsPage.jsx`, `settingsConstants.js`, or existing `GET`/`PATCH /api/v1/admin/settings` consumers and tests (verified live: all 45 admin tests and production build pass unchanged).
- Legacy `store_settings` documents missing `maxActiveCustomerPickupOrders` automatically default to `env.MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS` (`2`) on both `GET /api/v1/admin/settings` and checkout enforcement without requiring a destructive data migration.
- Lets shop owners configure guest vs. registered pickup limits independently.

*Follow-up note:* `apps/admin/src/pages/SettingsPage.jsx` currently edits only the original 6 fields; adding a UI input for `maxActiveCustomerPickupOrders` can be done in a subsequent admin UI update when approved.

---

## 6. Production Environment Validation Matrix (`DEPLOY-002`)

| Check | `development` / `test` | `staging` | `production` |
|---|---|---|---|
| Secret min length (`JWT_ACCESS_SECRET`, `GUEST_TOKEN_SECRET` ≥ 32 chars) | Enforced | Enforced | Enforced |
| `EMAIL_API_KEY` (≥ 8 chars) & valid `EMAIL_FROM_ADDRESS` when `EMAIL_ENABLED=true` | Enforced | Enforced | Enforced |
| `STOREFRONT_ORIGIN` & `ADMIN_ORIGIN` must be `https://` | Not enforced | Not enforced | **Enforced** |
| `STOREFRONT_ORIGIN` & `ADMIN_ORIGIN` must not be localhost/loopback/local | Not enforced | Not enforced | **Enforced** |
| `MONGODB_URI` valid `mongodb://` / `mongodb+srv://`, non-loopback/local hosts | Not enforced | Not enforced | **Enforced** |
| `RAZORPAY_KEY_ID` must start with `rzp_live_` | Not enforced | Not enforced (`rzp_test_*` allowed) | **Enforced** |
| `BCRYPT_ROUNDS` minimum | `>= 4` | `>= 4` | **`>= 10`** (recommended: `12`; OWASP bcrypt baseline) |
| `EMAIL_ENABLED` must be `true` (and key not `re_replace_with_*` placeholder) | Optional | Optional | **Enforced** |
| `JWT_ACCESS_SECRET !== GUEST_TOKEN_SECRET` | Not enforced | Not enforced | **Enforced** |

---

## 7. Tests Added and Actual Execution Results

### New / Expanded Tests
- **`server/tests/db.test.js` (+1 test):** Full `DB-001` test on a dedicated `MongoMemoryReplSet` with `NODE_ENV=production` (`autoIndex: false`): `/ready` `503` → `ensureDatabaseIndexes()` → `/ready` `200`, all 15 models registered, idempotency preserves custom non-schema index, compound/partial/sparse/TTL indexes verified, `11000` duplicate rejections verified across 6 collections (`User`, `Brand` collation, `Order` idempotency, `WebhookEvent`, `MediaAsset`, `Notification`, `InventoryTransaction` duplicate `INITIAL_STOCK`), and simulated `createIndexes()` failure reverts `/ready` to `503`.
- **`server/tests/refunds.test.js` (+1 test + assertions in 2 existing tests):** HTTP-level assertions confirming `refundRequestedBy` equals `admin.user._id` for both accepted-payment and orphan-payment refunds, plus rejection of `null`, `undefined`, `{}`, `{ _id }`-only, and malformed `{ id }` actors with `401 AUTH_INVALID_USER`.
- **`server/tests/env.test.js` (+24 tests):** Valid production (Atlas SRV, multi-host replica set, `BCRYPT_ROUNDS=10`), staging, development, and 20 rejected unsafe production cases confirming zero secret/URI leakage in error messages.
- **`server/tests/pickupLimits.test.js` (+4 tests):** Registered/guest cap boundaries, legacy settings fallback, independent scopes, `RAZORPAY` and `EXPIRED`/`CANCELLED`/`COLLECTED` exclusions, idempotent replay at cap, 5-way concurrent registered-customer checkout race (`2 × 201`, `3 × 429`), 5-way concurrent guest checkout race (same email+phone and same phone-only, `2 × 201`, `3 × 429`), and inactive guest order exclusion.

### Live Execution Results
| Package | Command | Exit | Result |
|---|---|---:|---|
| `server` | `npm test` | `0` | **19 / 19** test files · **177 / 177** tests passed · `112.85s` |
| `apps/admin` | `npm test` | `0` | **10 / 10** test files · **45 / 45** tests passed · `22.20s` |
| `apps/admin` | `npm run build` | `0` | Vite `v6.4.6` · `1642` modules · `9.35s` (`index-BUi-9EyY.js 474.24 kB`, gzip `125.42 kB`) |
| `apps/storefront` | `npm test` | `0` | **19 / 19** test files · **62 / 62** tests passed · `28.18s` |
| `apps/storefront` | `npm run build` | `0` | Vite `v6.4.6` · `1647` modules · `9.50s` (`index-CoWe4RNq.js 386.75 kB`, gzip `111.91 kB`) |

**Total:** **48 / 48 test files · 284 / 284 tests passed · 0 failed · 2 / 2 production builds succeeded.**

---

## 8. Remaining Known Limitations

- `apps/admin/src/pages/SettingsPage.jsx` does not yet render an input for `maxActiveCustomerPickupOrders` (backend API supports it; default `2` applies until updated via API or a future admin UI tweak).
- `ensureIndexes.js` was not executed against a live MongoDB Atlas cluster in this phase (verified against a local `MongoMemoryReplSet` with `autoIndex: false`).
- `maxActiveGuestPickupOrders` / `maxActiveCustomerPickupOrders` are distinct per-scope caps; a single person placing orders as both guest and registered customer could hold up to `guestCap + customerCap` active reservations.
- External deployment items (Atlas backups/restore drill, Render env/proxy hops, Vercel custom domains, Razorpay Live webhooks, Resend SPF/DKIM/DMARC, monitoring/alerts) remain pending staging/live verification.

---

## 9. Scope Boundary Confirmation

Confirmed: **no unrelated Phase 6 findings were modified**, including:
- `AUTH-001` (shared refresh cookie between storefront and admin)
- `AUTH-002` (cross-site cookie/domain deployment strategy)
- `DEPLOY-001` (Vercel SPA rewrites)
- `DEPLOY-003` (proxy trust and staging cookie behavior)
- `DEP-001` / `DEP-002` (dependency vulnerability remediation)
- `PAY-002` (Razorpay SDK timeout)
- `MEDIA-001` (stuck media deletion recovery)
- All other medium, low, and informational findings from [PHASE_6A_PRODUCTION_READINESS_AUDIT.md](file:///d:/rup/docs/PHASE_6A_PRODUCTION_READINESS_AUDIT.md).

Phase 6B.2 has **not** been started. Production deployment remains **HOLD** until remaining blockers (`AUTH-001`, `AUTH-002`, `DEP-001`, `DEPLOY-001`) and staging verification are complete.
