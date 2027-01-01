# Phase 0.2 — Final Architecture Consistency & Reliability Review

> **Status:** Documentation-only consistency and reliability pass completed. No application code exists yet.  
> **Scope:** Cross-checked all 7 existing documents in `docs/` (`ARCHITECTURE.md`, `DATABASE_DESIGN.md`, `API_DESIGN.md`, `ORDER_LIFECYCLE.md`, `SECURITY_REQUIREMENTS.md`, `IMPLEMENTATION_ROADMAP.md`, `PHASE_0_1_DECISIONS.md`).

---

## 1. Issues Found

| # | Severity | Issue | Document(s) Affected |
| --- | --- | --- | --- |
| 1 | High | Stale reference to `products.pricePaise` in payment security rule (should be `product_variants.pricePaise`) | `SECURITY_REQUIREMENTS.md` |
| 2 | High | `GET /admin/products/:id` implied parent `products` owned `stockQuantity` and `reservedQuantity` | `API_DESIGN.md` |
| 3 | High | `POST /payments/razorpay/create-order` and `POST /payments/razorpay/verify` restricted to `Customer` only — would have blocked **guest** Razorpay checkout | `API_DESIGN.md` |
| 4 | High | `webhook_events` returned `200 OK` on any duplicate key (`PROCESSING` included) with no lease/expiry — a crash mid-flight would permanently drop or suppress the event | `DATABASE_DESIGN.md`, `ORDER_LIFECYCLE.md` |
| 5 | High | `orders.idempotencyKey` used a **globally** unique sparse index instead of user/guest-scoped uniqueness, and lacked payload-mismatch detection | `DATABASE_DESIGN.md`, `API_DESIGN.md`, `ORDER_LIFECYCLE.md` |
| 6 | High | Refund lifecycle lacked persist-first request state, ambiguous-timeout reconciliation, and explicit rule forbidding automatic inventory restock on refund | `DATABASE_DESIGN.md`, `ORDER_LIFECYCLE.md` |
| 7 | Medium | Stale reference to "Two separate status fields" and `products` (instead of `product_variants`) in transaction trade-off table | `ARCHITECTURE.md` |
| 8 | Medium | Dead `reservationStatus: 'NONE'` enum value present in DB schema but unused in state machine; diagram showed `Customer collects` and `Admin` instead of `Staff/Admin` | `DATABASE_DESIGN.md`, `ORDER_LIFECYCLE.md` |
| 9 | Medium | `orders.cancelledBy` lacked `'GUEST'`; `completedBy` and `recordedBy` notes said "admin" instead of "staff or admin" | `DATABASE_DESIGN.md` |
| 10 | Medium | Auth terminology conflated `Authenticated` (any logged-in role) with `Customer-only` shopping/order endpoints | `API_DESIGN.md`, `SECURITY_REQUIREMENTS.md` |
| 11 | Low | Missing authoritative 13-collection inventory table tying `DATABASE_DESIGN.md` and `ARCHITECTURE.md` module ownership together | `ARCHITECTURE.md`, `DATABASE_DESIGN.md` |
| 12 | Low | Error envelope example referenced `productId` instead of `variantId` | `API_DESIGN.md` |

---

## 2. Corrections Made

- **`ARCHITECTURE.md`:** Fixed three-status-field table row (`orderStatus`, `paymentStatus`, `reservationStatus`), replaced `products` with `product_variants` in transaction & pricing rows, added authoritative 13-collection summary, tightened expiry guard phrasing.
- **`DATABASE_DESIGN.md`:** Added **Authoritative Collection Inventory (13 Collections)** table; removed unused `'NONE'` from `reservationStatus`; added `'GUEST'` to `cancelledBy`; updated `completedBy`/`recordedBy` to staff or admin; replaced global `idempotencyKey` index with compound partial unique `{ idempotencyScope, idempotencyKey }` + `idempotencyRequestHash`; added lease/retry fields to `webhook_events`; added refund lifecycle fields & unique sparse indexes to `payments`.
- **`API_DESIGN.md`:** Standardized auth tiers (`Public`, `Guest/Token`, `Authenticated`, `Customer-only`, `Customer or Guest/Token`, `Staff+`, `Admin`, `Webhook`); enabled guest Razorpay `create-order`/`verify`; clarified `GET /products` & `GET /admin/products/:id` derive pricing/stock from `product_variants`; updated error envelope example to include `variantId`; documented scoped checkout idempotency behavior.
- **`ORDER_LIFECYCLE.md`:** Updated state diagram labels to `Staff/Admin`; replaced webhook strategy with **lease-based crash-safe recovery (§5)**; added **Refund Lifecycle & Strict Inventory Rule (§5.1)**; removed implicit auto-restock language from cancellation policy table & examples; updated failure scenarios table for stale webhook leases and scoped checkout idempotency.
- **`SECURITY_REQUIREMENTS.md`:** Replaced `products.pricePaise` with `product_variants.pricePaise`; separated `Authenticated` vs `Customer-only` vs `Staff+` vs `Admin-only` in RBAC table.
- **`IMPLEMENTATION_ROADMAP.md`:** Added `reconcileWebhooks.job.js`, scoped checkout idempotency, guest Razorpay verify, persist-first refund lifecycle, and stale-lease/payload-mismatch tests to Phase 3.

---

## 3. Final Authoritative Collection Inventory (13 Collections)

| # | Collection | Owning Module | Notes |
| --- | --- | --- | --- |
| 1 | `users` | `users` | Roles: `customer`, `staff`, `admin` |
| 2 | `refresh_tokens` | `auth` | Rotating hashed refresh tokens with `familyId` |
| 3 | `categories` | `categories` | Optional self-referencing `parentId` |
| 4 | `brands` | `brands` | Cosmetics brand metadata & logo |
| 5 | `products` | `products` | Parent catalog item (**no** pricing or stock) |
| 6 | `product_variants` | `products` | Sellable SKU owning price, stock, reserved, threshold |
| 7 | `carts` | `cart` | Authenticated customer carts (`variantId` + qty) |
| 8 | `orders` | `orders` | Immutable snapshots, tax snapshot, 3 statuses, scoped idempotency, guest token hash |
| 9 | `payments` | `payments` | Payment attempts, store tenders, refund state machine |
| 10 | `inventory_transactions` | `inventory` | Append-only variant inventory audit ledger |
| 11 | `webhook_events` | `payments` | Lease-based crash-safe idempotency & retry log |
| 12 | `counters` | `orders` | Atomic `orderNumber` sequence generator |
| 13 | `store_settings` | `settings` | Singleton TTL, tax mode, and guest cap config |

*(Modules `media`, `notifications`, and `reports` own **0** collections.)*

---

## 4. Final Webhook Recovery Strategy (Updated in Phase 0.3 — Fenced Leases)

- Preserve raw-body HMAC-SHA256 verification (`crypto.timingSafeEqual`) and unique index `{ provider: 1, eventId: 1 }`.
- Every claim/reclaim generates a unique **`leaseToken`** (`crypto.randomUUID()`) stored alongside `lockedAt` and `leaseExpiresAt = now + 60s`.
- **Fencing requirement:** Lease renewal, completion (`PROCESSED`/`IGNORED`), and failure (`RETRYABLE_FAILED`/`DEAD_LETTER`) updates MUST match `{ _id, processingStatus: 'PROCESSING', leaseToken: currentToken }`.
- **Transaction boundary:** The final `webhook_events` completion update runs **inside the same MongoDB transaction** as order/payment/inventory mutations; if `0` documents match, the worker throws `WEBHOOK_LEASE_LOST` and rolls back the entire transaction so a stalled worker can never overwrite a reclaiming worker.
- On duplicate `11000`:
  - `PROCESSED` / `IGNORED` / `DEAD_LETTER` → return `200 OK` (no side effects).
  - `PROCESSING` with **active lease** (`leaseExpiresAt > now`) → return `503 Service Unavailable` so Razorpay retries if the active worker crashes.
  - `PROCESSING` with **expired lease** (crashed/stalled worker) OR `RETRYABLE_FAILED` (`nextRetryAt <= now`) → atomically reclaim with a **new `leaseToken`**, increment `attemptCount`, reset lease.
- Always check domain idempotency (already `CAPTURED` / already `REFUNDED`) before applying mutations.
- Transient failures mark `RETRYABLE_FAILED` with backoff; exceeding max attempts (5) marks `DEAD_LETTER` and alerts admin.
- Background `reconcileWebhooks.job.js` sweeps stale leases, due retries, and stuck `PENDING_PAYMENT` orders.

### Phase 0.3 — Razorpay Refund Idempotency Clarification
- Do **not** assume Razorpay's standard Refund API enforces provider-side idempotency on `notes`, `receipt`, or MongoDB's unique `refundIdempotencyKey`.
- Treat `refundIdempotencyKey` as a **local concurrency lock** + **provider correlation marker** only.
- On timeout / ambiguous `5xx`, transition to `UNKNOWN_PENDING_RECONCILIATION` + `needsManualReview: true` and reconcile via `GET /v1/payments/:razorpayPaymentId/refunds` (`refundLastCheckedAt` tracked):
  - Exactly 1 match (`amountPaise` + correlation marker) → attach `razorpayRefundId` and advance state.
  - >1 matches or ambiguous match → mandatory manual review; never auto-retry.
  - 0 matches → wait propagation window (e.g., 10 min), then flag for explicit admin decision (no silent blind retries).
- Added explicit Phase 3 test scenarios for fenced lease preemption, timeout after provider-side refund creation, duplicate `refund.processed` webhook, and ambiguous reconciliation.

---

## 5. Final Checkout Idempotency Strategy

- `idempotencyScope`:
  - Authenticated customer: `user:<userId>`
  - Guest checkout: `guest:<sha256(normalizedEmail|normalizedPhone)>`
- `idempotencyRequestHash`: SHA-256 of canonical payload (sorted `[{ variantId, quantity }]`, `paymentMethod`, normalized contact).
- Compound partial unique index:
  ```js
  { idempotencyScope: 1, idempotencyKey: 1 }
  // { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
  ```
- **Same scope + same key + same hash** → return original order (`200 OK`, no extra stock reservation).
- **Same scope + same key + different hash** → return `409 Conflict` (`IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`).
- **Concurrent duplicates** → loser hits `11000`, aborts transaction (no double reservation), fetches winner, compares hash, returns winner or `409`.

---

## 6. Remaining Risks & Unresolved Decisions (No Silent Assumptions)

- **Shop-owner/accountant confirmations still pending:**
  1. Tax mode (`INCLUSIVE` vs `EXCLUSIVE` vs `NONE`) and required invoice breakdown (GST %, HSN, GSTIN).
  2. Whether customers may submit online cancellation *requests* for paid orders (vs. contacting shop directly).
  3. Transactional email provider & sender domain.
  4. Mandatory pickup PIN entry vs. `orderNumber` + name/phone check at counter.
  5. Max active unpaid `PAY_AT_STORE` reservations per guest phone/email (suggested default: `2`).
- **Policy question surfaced in Phase 0.2:** Should `admin`/`staff` accounts be blocked from `/cart/*` and customer `/orders` routes (`Customer-only`, current documentation), or allowed to shop under the same email? Defaulting to separate customer accounts keeps operational audits clean; confirm if you prefer otherwise.
- **Operational risk:** Razorpay API timeouts during refund creation leave `refundStatus: 'UNKNOWN_PENDING_RECONCILIATION'` until the reconciliation job confirms whether Razorpay created the refund — requires monitoring alerts on `needsManualReview: true`.

---

## 7. Document Consistency Checklist

| Check | Status |
| --- | --- |
| Product owns metadata only; `product_variants` owns price, SKU, stock, reserved, threshold | Pass |
| Checkout, tax, listings, verify, and snapshots use `product_variants.pricePaise` | Pass |
| Collection count = **13** across `ARCHITECTURE.md` and `DATABASE_DESIGN.md` | Pass |
| All 3 status fields (`orderStatus`, `paymentStatus`, `reservationStatus`) consistent; dead `NONE` removed | Pass |
| `Staff+` vs `Admin` vs `Customer-only` vs `Authenticated` vs `Guest/Token` consistent | Pass |
| Guests can call Razorpay `create-order` / `verify` with `guestAccessToken` | Pass |
| Guest orders cannot be accessed by guessing `orderId` or `orderNumber` | Pass |
| Webhook recovery handles crashes, duplicates, concurrent deliveries, retries, dead-letter | Pass |
| Checkout idempotency properly scoped per user/guest with payload hash check | Pass |
| Refund lifecycle is persist-first, admin-only, timeout-safe, and **never** auto-restocks | Pass |
| Collected-order terminal invariant preserved everywhere | Pass |
| No application code created | Pass |
