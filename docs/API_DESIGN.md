# REST API Design — Cosmetics Store E-Commerce & Pickup Platform

> **Phase 0 Deliverable** — Endpoint groups, conventions, auth levels, request/response contracts, and error handling.  
> **Base Path:** `/api/v1`  
> **Format:** JSON (`application/json`), except multipart image uploads (`multipart/form-data`) and Razorpay webhooks (raw body preserved for HMAC verification).

---

## 1. Global API Conventions

### 1.1 Standard Response Envelopes

**Success (single resource or action):**
```json
{
  "success": true,
  "data": { ... },
  "meta": { "requestId": "req_8f2a9c..." }
}
```

**Success (paginated list):**
```json
{
  "success": true,
  "data": [ ... ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 148,
    "totalPages": 8,
    "hasNext": true,
    "hasPrev": false
  },
  "meta": { "requestId": "req_8f2a9c..." }
}
```

**Error:**
```json
{
  "success": false,
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message": "Only 2 unit(s) available for Velvet Matte Lipstick.",
    "details": [
      { "variantId": "...", "productId": "...", "requested": 4, "available": 2 }
    ]
  },
  "meta": { "requestId": "req_8f2a9c..." }
}
```

### 1.2 Standard HTTP Status Codes
| Code | Usage |
| --- | --- |
| `200 OK` | Reads, updates, idempotent webhooks already processed |
| `201 Created` | Resource creation (register, product, category, order) |
| `204 No Content` | Successful logout or delete/archive with no body |
| `400 Bad Request` | Malformed JSON, invalid ObjectId, invalid state transition |
| `401 Unauthorized` | Missing, expired, or invalid access token / invalid webhook signature |
| `403 Forbidden` | Authenticated, but lacks role or resource ownership |
| `404 Not Found` | Resource does not exist |
| `409 Conflict` | Duplicate slug/SKU/email, insufficient stock, optimistic lock conflict |
| `422 Unprocessable Entity` | Schema validation failures (field-level `details[]`) |
| `429 Too Many Requests` | Rate limit exceeded |
| `500 Internal Server Error` | Unexpected error (never leak stack traces or internal DB details in prod) |

### 1.3 Pagination, Sorting & Filtering
- Default: `?page=1&limit=20` (server enforces max `limit=100`).
- Sorting: allow-listed keys only (e.g., `price_asc`, `price_desc`, `newest`, `name_asc`). Never pass raw user strings into `.sort()`.
- All monetary values in request/response bodies are **integer paise** (with frontend formatting to `₹`).

### 1.4 Idempotency
- `POST /api/v1/orders` accepts an optional `Idempotency-Key` header (UUID), **scoped per user** (`user:<userId>`) or **per guest contact** (`guest:<sha256(email|phone)>`) via compound partial unique index `{ idempotencyScope, idempotencyKey }`.
  - Same scope + same key + same payload hash → returns original order (`200 OK`, no duplicate stock reservation).
  - Same scope + same key + **different** payload hash → returns `409 Conflict` (`IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`).
- `POST /api/v1/webhooks/razorpay` uses raw-body HMAC verification plus a **lease-based, crash-safe** `webhook_events` record (see `ORDER_LIFECYCLE.md` §5).

---

## 2. Endpoint Groups

Legend for **Auth**:
- `Public` — no token required.
- `Guest/Token` — unauthenticated caller presenting valid `orderNumber` + `guestAccessToken` (never `orderId` or `orderNumber` alone).
- `Authenticated` — any valid logged-in access token (`customer`, `staff`, or `admin`), used strictly for self-service account endpoints (`/auth/me`, `/auth/logout`, `/auth/change-password`).
- `Customer-only` — valid access token with `role === 'customer'`, strictly scoped to `userId: req.user.id` (keeps store staff/admin operational accounts separate from customer shopping carts/orders).
- `Customer or Guest/Token` — either a `Customer-only` session owning the order, or a valid `guestAccessToken` matching the order.
- `Staff+` — valid access token with `role` in `['staff', 'admin']` (order preparation, pickup verification, `PAY_AT_STORE` tender collection **only**).
- `Admin` — valid access token with `role === 'admin'` (full control including catalog, pricing, inventory adjustments, refunds, reports, customers, settings).
- `Webhook` — HMAC-SHA256 signature verification (`x-razorpay-signature`) on raw request body; **no JWT auth**.

### 2.1 System Health
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Liveness probe (process running) |
| `GET` | `/ready` | Public | Readiness probe (verifies MongoDB connection) |

### 2.2 Authentication (App-Isolated Namespaces)

Both frontend applications use **isolated refresh-cookie namespaces** so storefront and admin sessions never collide in the same browser:

- **Storefront (`/api/v1/auth/storefront/*`)** — Customer-only login/register (`customer`), host-only cookie `sf_refresh_token` (`Path=/api/v1/auth/storefront`, `HttpOnly`, `SameSite=Lax`, `Secure` in production and HTTPS staging), `Origin` checked against `STOREFRONT_ORIGIN`. Protected routes (`/me`, `PATCH /me`, `/change-password`) enforce `authenticate` + `requireCustomer`.
- **Admin (`/api/v1/auth/admin/*`)** — Staff/Admin-only login (`staff`, `admin`; **no `/register` route**), host-only cookie `adm_refresh_token` (`Path=/api/v1/auth/admin`, `HttpOnly`, `SameSite=Lax`, `Secure` in production and HTTPS staging), `Origin` checked against `ADMIN_ORIGIN`. Protected routes (`/me`, `PATCH /me`, `/change-password`) enforce `authenticate` + `requireStaffOrAdmin`.
- **Legacy (`/api/v1/auth/*`, *deprecated — `development`/`test` only*)** — Retained solely in `development` and `test` environments for backward compatibility (`refresh_token`, `Path=/api/v1/auth`, `appScope: 'legacy'`, no role guard on protected routes). **Not mounted** in `staging` or `production` (returns standard `404 NOT_FOUND`).

Refresh tokens are bound to their `appScope` (`storefront`, `admin`, `legacy`) in MongoDB; presenting a token from one scope to another returns `401 INVALID_REFRESH_TOKEN` without revoking the other session. Password change atomically revokes active refresh tokens across **all** scopes and families for that user.

Endpoints within each namespace (relative to `/auth/storefront`, `/auth/admin`, or `/auth`):

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/register` | Public *(storefront & legacy only)* | Register a new customer account |
| `POST` | `/login` | Public | Authenticate allowed role(s); sets app-scoped httpOnly refresh cookie & returns access token |
| `POST` | `/refresh` | App-scoped Refresh Cookie + CSRF | Rotate refresh token within same `appScope` and issue new access token. Requires exact namespace `Origin` or (when `Origin` is absent) `X-Requested-With: fetch`; if `Sec-Fetch-Site` is present, only `same-origin`/`same-site` is accepted (`403` otherwise). |
| `POST` | `/logout` | App-scoped Refresh Cookie + CSRF | Revoke matching refresh token family and clear cookie with matching name/path/attributes (same CSRF contract as `/refresh`). |
| `GET` | `/me` | Authenticated *(role-scoped)* | Return current authenticated user profile (`customer` on storefront, `staff`/`admin` on admin). |
| `PATCH` | `/me` | Authenticated *(role-scoped)* | Update own profile (`name`, `phone` — never `role` or `isActive`). |
| `POST` | `/change-password` | Authenticated *(role-scoped)* | Change password (requires current password; rejects reuse with `400 PASSWORD_REUSE_NOT_ALLOWED`; atomically revokes ALL sessions across all scopes). |

### 2.3 Public Catalog (`/api/v1/categories`, `/api/v1/brands`, `/api/v1/products`)
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/categories` | Public | List active categories (flat or tree) |
| `GET` | `/brands` | Public | List active brands |
| `GET` | `/products` | Public | List active, non-archived parent products (with ≥1 active variant) using database-side `$facet` aggregation. Filters: `q`, `category`, `brand`, `minPrice`, `maxPrice`, `inStock`, `sort`, `page`, `limit`. **Price semantics:** filters match products having ≥1 active variant satisfying all requested filters; returned `minPricePaise`, `maxPricePaise`, and `variants[]` represent **all** active, non-archived variants of each matched product (never hiding cheaper/pricier shades). `price_asc`/`price_desc` sorts by the matched variant min price when price filters are active. Never exposes `stockQuantity`/`reservedQuantity` internals. |
| `GET` | `/products/:slug` | Public | Get product details + active `variants[]` (each with `pricePaise`, `mrpPaise`, `optionValues`, `availableQuantity`) |
| `POST` | `/products/variants/lookup` | Public | Read-only batch lookup for guest-cart hydration (`{ variantIds: string[] }`, strict 24-hex ObjectIds, 1–50 items, rejects extra fields/query params). Returns `{ items[], unavailableVariantIds[] }` containing only active, non-archived variants under active, non-archived products (`productId`, `name`, `slug`, `variantId`, `sku`, `label`, `optionValues`, `images`, `productImages`, `imageUrl`, `unitPricePaise`, `availableQuantity`, `isAvailable`, `inStock`). Never exposes internal `stockQuantity`, `reservedQuantity`, `lowStockThreshold`, or admin fields. |

### 2.4 Shopping Cart (`/api/v1/cart`)
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/cart` | Customer-only | Fetch cart hydrated with **live** `product_variants.pricePaise`, images, and availability flags |
| `POST` | `/cart/items` | Customer-only | Add item `{ variantId, quantity }` (validates variant/product active & quantity bounds) |
| `POST` | `/cart/merge` | Customer-only | Merge client `localStorage` guest cart items into authenticated customer's cart after login |
| `PATCH` | `/cart/items/:variantId` | Customer-only | Update quantity (if `0`, removes item) |
| `DELETE` | `/cart/items/:variantId` | Customer-only | Remove item from cart |
| `DELETE` | `/cart` | Customer-only | Clear entire cart |

### 2.5 Orders & Checkout (`/api/v1/orders`)
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/orders` | Public (`Customer-only` or Guest) | Create order. Authenticated customers use server cart (or explicit items). Guests pass `{ items: [{ variantId, quantity }], guest: { name, email, phone }, paymentMethod, pickupNotes? }`. **Ignores any frontend prices/totals/taxes.** Always reads authoritative `product_variants.pricePaise`. Atomically reserves variant stock. Supports scoped `Idempotency-Key`. For guests, returns `guestAccessToken` in the response (never emailed; deterministic derivation supports idempotent retry recovery). For `RAZORPAY`, returns `order` + local payment metadata (`POST /payments/razorpay/create-order` creates the provider order). |
| `GET` | `/orders` | Customer-only | List **own** orders (paginated, filterable by status) |
| `GET` | `/orders/:orderId` | Customer-only | Get **own** order detail + payment summary (enforces `userId === req.user.id`) |
| `POST` | `/orders/:orderId/cancel` | Customer-only | Self-cancel **own** eligible unpaid order (policy-gated; see `ORDER_LIFECYCLE.md` §2.1) |
| `GET` | `/orders/guest` | Guest/Token | View guest order using `?orderNumber=...` with the guest access token passed exclusively in the `X-Guest-Token` header (query-string `token` is rejected with `422` via strict query validation). Returns `404` on any missing/mismatched header token to prevent enumeration. |
| `POST` | `/orders/guest/cancel` | Guest/Token | Cancel eligible unpaid guest order (requires valid `orderNumber` + `guestAccessToken`) |

> **Deferred / Not Implemented:** `POST /api/v1/orders/guest/resend-link` is not registered or implemented in the current backend (deferred pending future guest-recovery design).

### 2.6 Payments (`/api/v1/payments` & `/api/v1/webhooks`)
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/payments/razorpay/create-order` | Customer or Guest/Token | Create/retry a Razorpay payment order for an existing eligible `PENDING_PAYMENT` order whose reservation has not expired |
| `POST` | `/payments/razorpay/verify` | Customer or Guest/Token | **UX confirmation only.** Verifies HMAC signature of `razorpay_order_id + '|' + razorpay_payment_id` against server secret. Checks current DB state and returns order status — **or** triggers safe reconciliation fetch from Razorpay API if webhook hasn't landed yet, using the same idempotent commit path. Never trusts client claim alone. |
| `POST` | `/webhooks/razorpay` | Webhook | Official source of truth for Razorpay events (`payment.captured`, `payment.failed`, `refund.processed`). Uses raw body middleware + HMAC verification + lease-based crash-safe `webhook_events` idempotency guard. |

---

## 3. Admin & Staff Endpoint Groups (`/api/v1/admin`)

Every route under `/api/v1/admin/*` explicitly uses either `requireRole('admin')` (**Admin**) or `requireRole('admin', 'staff')` (**Staff+**). **`staff` is strictly denied** access to catalog pricing, inventory adjustments, refunds, reports, customer management, and store settings.

### 3.1 Catalog Management
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/admin/categories` | Admin | List all categories (including inactive) |
| `POST` | `/admin/categories` | Admin | Create category |
| `PATCH` | `/admin/categories/:id` | Admin | Update category / toggle active |
| `DELETE` | `/admin/categories/:id` | Admin | Deactivate or delete only if no products reference it |
| `GET` | `/admin/brands` | Admin | List all brands |
| `POST` | `/admin/brands` | Admin | Create brand |
| `PATCH` | `/admin/brands/:id` | Admin | Update brand / toggle active |
| `DELETE` | `/admin/brands/:id` | Admin | Deactivate or delete only if no products reference it |
| `GET` | `/admin/products` | Admin | List all products (including inactive, low-stock, archived filter) |
| `GET` | `/admin/products/:id` | Admin | Full parent product detail plus its `variants[]` (which own `pricePaise`, `stockQuantity`, `reservedQuantity`, `lowStockThreshold`) |
| `POST` | `/admin/products` | Admin | Create parent product + initial variant(s) (initial stock > 0 writes `INITIAL_STOCK` ledger entry per variant) |
| `PATCH` | `/admin/products/:id` | Admin | Update parent product metadata/active flag |
| `POST` | `/admin/products/:id/archive` | Admin | Soft-archive product (`isArchived: true, isActive: false`) |
| `POST` | `/admin/products/:id/restore` | Admin | Un-archive product |
| `GET` | `/admin/products/:productId/variants` | Admin | List all variants (including inactive/archived) for a product |
| `POST` | `/admin/products/:productId/variants` | Admin | Add a new sellable variant (shade/size/pack) with unique SKU, price, `lowStockThreshold`, and optional initial stock |
| `PATCH` | `/admin/variants/:variantId` | Admin | Update variant details, price, `lowStockThreshold`, images, active flag (**cannot** directly overwrite `stockQuantity` or `reservedQuantity`) |
| `POST` | `/admin/variants/:variantId/archive` | Admin | Soft-archive variant |
| `POST` | `/admin/variants/:variantId/restore` | Admin | Restore soft-archived variant |

### 3.2 Inventory Management
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/admin/inventory/low-stock` | Staff+ | Active, non-archived variants (under active, non-archived products) where derived `availableQuantity` (`stockQuantity - reservedQuantity`) `<= lowStockThreshold` |
| `POST` | `/admin/inventory/adjust` | Admin | Atomic manual adjustment `{ variantId, type: 'INITIAL_STOCK' \| 'RESTOCK' \| 'ADJUST_IN' \| 'ADJUST_OUT', quantity, reason }`. Server derives `productId`, deltas, balances, and `performedBy` (`req.user.id`); writes immutable `inventory_transactions` ledger record in the same transaction |
| `GET` | `/admin/inventory/variants/:variantId/transactions` | Staff+ | Paginated immutable audit log for a specific variant (newest first, optional `?type=`) |
| `GET` | `/admin/inventory/transactions` | Staff+ | Paginated immutable audit log (filter by `variantId`, `productId`, `orderId`, `type`) |

### 3.3 Order & Pickup Management
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/admin/orders` | Staff+ | List all orders (filter by `orderStatus`, `paymentStatus`, `paymentMethod`, `needsManualReview`, date range, search by `orderNumber`/phone/email) |
| `GET` | `/admin/orders/:orderId` | Staff+ | Full order detail. Field-level RBAC enforced in backend serialization: **`admin`** receives non-secret provider IDs (`razorpayOrderId`, `razorpayPaymentId`, `razorpayRefundId`), initiation/reconciliation/refund timestamps & failure notes, `orphanProviderOrderIds`, and `orphanPaymentDetails[]` (omitting lease tokens & idempotency keys); **`staff`** receives lean pickup/collection fields only (no provider/reconciliation/orphan metadata and no `customerSnapshot.email`). |
| `PATCH` | `/admin/orders/:orderId/status` | Staff+ | Advance order along fulfillment transitions (`CONFIRMED` → `PACKING` → `READY_FOR_PICKUP`) |
| `POST` | `/admin/orders/:orderId/collect` | Staff+ | Mark order `COLLECTED` (optional pickup code check). For `PAY_AT_STORE` orders, requires payment collection tender `{ collectedMethod: 'CASH' | 'UPI' | 'CARD' }` and atomically commits payment + variant stock deduction |
| `POST` | `/admin/orders/:orderId/cancel` | Admin | Cancel eligible order with mandatory `reason`; releases reservation or initiates refund state (`REFUND_PENDING`) |
| `POST` | `/admin/orders/:orderId/mark-no-show` | Admin | Mark uncollected `READY_FOR_PICKUP` unpaid order as `EXPIRED` and release variant stock |
| `POST` | `/admin/orders/:orderId/refund` | Admin | Initiate full Razorpay refund (`{ reason, orphanOrderId?, orphanPaymentId?, confirmRetryAfterReconciliation? }`; strict schema rejects client amounts/payment IDs). Supports accepted payments and independent captured orphan payments. Returns `202` (`PROCESSING`), `502` (`FAILED`), `503` (`UNKNOWN_PENDING_RECONCILIATION`), or `409` on duplicate/ineligible/unreconciled retries (**strictly Admin-only; Staff gets 403**) |

### 3.4 Media Management (Cloudinary)
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/admin/media` | Admin | Paginated, environment-scoped listing of `media_assets` supporting strict query filters: `purpose` (`products\|categories\|brands`), `status` (`AVAILABLE\|DELETING`), `needsManualReview` (`true\|false`), `page` (`>=1`, default `1`), `limit` (`1..100`, default `20`). Sorted `createdAt DESC, _id DESC`. Returns standard envelope with `pagination` (`page`, `limit`, `total`, `totalPages`, `hasNext`, `hasPrev`). Omits `deleteToken`, `_id`, credentials, and private config. |
| `POST` | `/admin/media/upload` | Admin | Upload image (`multipart/form-data` field `file`, `purpose`: `products\|categories\|brands`). Validates max 5 MB, JPEG/PNG/WebP MIME + binary magic-byte match (rejects SVG), uploads to server-controlled `<env>/<purpose>/<uuid>` folder. Returns `{ url, publicId, format, width, height, bytes }` (HTTPS only). |
| `DELETE` | `/admin/media` | Admin | Delete managed asset by `{ publicId }`. Rejects unmanaged/cross-environment IDs (`400 INVALID_PUBLIC_ID`). Refuses deletion (`409 MEDIA_ASSET_IN_USE`) if referenced by any product, variant, category, or brand (including **inactive and archived** records). No force-delete bypass. |

> **Partial-failure & recovery behavior on deletion:** Both synchronous `DELETE /admin/media` and background `recoverStuckMediaDeletions()` share one fenced state machine (`AVAILABLE → DELETING` with unique `deleteToken` and bounded lease `MEDIA_RECOVERY_STALE_MS`). Confirmed `'ok'` deletes the record (`200`); `'not found'` removes the stale record (`404 MEDIA_NOT_FOUND`); ambiguous errors or unexpected provider payloads stay `DELETING` with `deleteLastOutcomeAmbiguous: true` and scheduled backoff (`503 MEDIA_DELETE_AMBIGUOUS`); definite non-retryable `4xx` rejections stay `DELETING` flagged `deleteNeedsManualReview: true` (`502 MEDIA_DELETE_FAILED`); superseded claims return `409 MEDIA_DELETE_CONFLICT` without overwriting the newer claim. Neither path ever silently restores `AVAILABLE` after an ambiguous or failed provider call.

### 3.5 Sales & Dashboard Reports
All four endpoints strictly enforce `requireAdmin` (**`staff` and `customer` receive `403 Forbidden`**), use strict Zod query validation (unknown keys rejected with `422`), return **integer paise** internally, run database-side MongoDB aggregations (never loading full collections), and omit all customer PII (`customerSnapshot`, `email`, `phone`, `orderNumber`, `userId`, guest tokens).

- **Timezone & Date Boundaries:** All dates (`from`, `to`) are strict `YYYY-MM-DD` **UTC** calendar dates (`00:00:00.000Z` inclusive start through next-day `00:00:00.000Z` exclusive end). Default range when omitted is the trailing **30 UTC calendar days**. Max span is `366` days for `summary`, `top-products`, `payment-breakdown`, and `sales?groupBy=day`, and `1096` days for `sales?groupBy=month`. Every response returns `dateRange: { from, to, timezone: 'UTC' }`. *(Shop-local `Asia/Kolkata` timezone reporting is deferred until `store_settings` carries a configured timezone.)*
- **Recognized Revenue Definition:** Revenue (`revenuePaise`) and paid order counts include **only** accepted orders with `reservationStatus === 'COMMITTED'`, `paymentStatus === 'PAID'`, `orderStatus` in `['CONFIRMED', 'PACKING', 'READY_FOR_PICKUP', 'COLLECTED']`, and an accepted `Payment` record with `status === 'CAPTURED'` and `capturedAt` inside the UTC range (deduplicated per `orderId` via `$group` so retries, failed attempts, webhook replays, and `orphanPaymentDetails[]` can never double-count). Unpaid `PENDING_PAYMENT`, unpaid `PAY_AT_STORE`, `FAILED`, `VOID`, `CANCELLED`, `EXPIRED`, `REFUND_PENDING`, `REFUNDED`, and late-captured unallocated expired orders are excluded.
- **Refund & Liability Treatment:** Because v1 supports full refunds only:
  - `grossCapturedPaise` sums `order.totalPaise` for deduplicated captured accepted payments (`CAPTURED`/`REFUND_PENDING`/`REFUNDED`) on `COMMITTED` orders with `capturedAt` in range.
  - `refundedPaise` / `refundedOrdersCount` sums `order.totalPaise` for deduplicated `REFUNDED` + `refundStatus === 'PROCESSED'` accepted payments on `COMMITTED` orders with `refundProcessedAt` in range.
  - `refundPendingPaise` / `refundPendingCount` reflects the **live** snapshot of accepted orders currently in `paymentStatus === 'REFUND_PENDING'`.
  - `orphanRefundPendingPaise` / `orphanRefundPendingCount` tracks **live** captured `orphanPaymentDetails[]` entries awaiting/undergoing refund separately from accepted sales revenue.
- **Metric Basis & Known Limitations:**
  - `top-products` aggregates immutable `orders.items[]` snapshots (`lineTotalPaise`), explicitly labeled `revenueBasis: 'PRE_TAX_ITEM_LINE_TOTAL'` because order-level `taxPaise` and `discountPaise` are not allocated per line item in the schema.
  - `pendingPickups`, `lowStockCount`, `needsManualReviewCount`, `refundPending*`, and `orphanRefundPending*` are live point-in-time counts (unaffected by `from`/`to`). `lowStockCount` reuses `inventory.service.js#countLowStockVariants()`.
  - `payment-breakdown` buckets **all** `provider === 'RAZORPAY'` payments into `RAZORPAY` (never mixing Razorpay UPI with in-store `UPI`) and `provider === 'STORE'` payments into `CASH`, `UPI`, or `CARD`. Server computes integer `shareBps` (`0..10000`).
  - *Recommended future index:* Add `{ status: 1, capturedAt: -1 }` and `{ refundStatus: 1, refundProcessedAt: -1 }` on `payments` once order volume grows substantially.
  - **Staff Overview:** Staff accounts never call `/admin/reports/*`; `apps/admin` loads Staff operational workload strictly through existing `requireStaffOrAdmin` endpoints (`GET /admin/inventory/low-stock` and `GET /admin/orders?orderStatus=...&limit=1`).

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/admin/reports/summary` | Admin | KPI cards: `revenuePaise`, `grossCapturedPaise`, `refundedPaise`, `refundedOrdersCount`, `totalOrders` (created in range), `paidOrdersCount`, live `pendingPickups` + breakdown, `lowStockCount`, `needsManualReviewCount`, `refundPending*`, `orphanRefundPending*` |
| `GET` | `/admin/reports/sales` | Admin | Zero-filled daily/monthly UTC time-series (`groupBy=day\|month`): `series[]` (`bucket`, `revenuePaise`, `grossCapturedPaise`, `refundedPaise`, `orderCount`) + `totals` |
| `GET` | `/admin/reports/top-products` | Admin | Best-selling products (`sortBy=revenue\|quantity`, `limit=1..50`) from immutable order snapshots (`PRE_TAX_ITEM_LINE_TOTAL`) |
| `GET` | `/admin/reports/payment-breakdown` | Admin | Recognized revenue & order count split by `RAZORPAY`, `CASH`, `UPI`, `CARD` with `shareBps` |

### 3.6 Customers & Store Settings
| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/admin/customers` | Admin | Paginated list of customer profiles (supports `page`, `limit`, `q`, `isActive`; safe profile fields only) |
| `GET` | `/admin/customers/:id` | Admin | Customer profile detail (safe fields only) |
| `PATCH` | `/admin/customers/:id/status` | Admin | Enable/disable customer account (`isActive`). Deactivation atomically revokes all active refresh tokens in one MongoDB transaction; reactivation does not restore revoked tokens. |
| `GET` | `/admin/settings` | Admin | Read runtime store settings (reservation TTLs, tax config, guest and customer pickup caps) |
| `PATCH` | `/admin/settings` | Admin | Update configurable store settings |
| `GET` | `/admin/notifications` | Admin | Read-only paginated email outbox status (filters: `status`, `eventType`, `orderId`). Returns masked recipient email and sanitized delivery status only (no `templateData`, bodies, or send/create endpoints) |

---

## 4. Critical Design Rule: Separation of Stock Editing from Product Editing

Notice that `PATCH /admin/variants/:variantId` and `PATCH /admin/products/:id` **explicitly forbid** mutating `stockQuantity` or `reservedQuantity`. All stock mutations must go through either:
1. Order lifecycle transactions (reserve / commit / release / expire), or
2. `POST /admin/inventory/adjust` with a mandatory `reason`.

This guarantees the `inventory_transactions` ledger never drifts from `product_variants.stockQuantity`.
