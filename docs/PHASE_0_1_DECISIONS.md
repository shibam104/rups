# Phase 0.1 — Architecture Review & Finalized Decisions

> **Status:** Review incorporated — awaiting final approval before Phase 1. No application code exists yet.  
> **Approved Baseline Retained:** Modular monolith, separate React storefront & admin apps, MongoDB replica set, integer paise, immutable order snapshots, append-only inventory ledger, separated `orderStatus`/`paymentStatus`/`reservationStatus`, Razorpay webhook idempotency, short-lived access JWT + rotating httpOnly refresh cookie.

---

## 1. Finalized Decisions

| # | Area | Finalized Decision | Key Rationale |
| --- | --- | --- | --- |
| D1 | **Product Variants** | Introduce a dedicated `product_variants` collection. **Every sellable item** (including single-variant products) has one `product_variants` document owning its `sku`, `pricePaise`, `mrpPaise`, `stockQuantity`, `reservedQuantity`, `lowStockThreshold`, and optional variant images. | Avoids dual code paths (`if product.hasVariants ... else ...`). Cart, orders, and inventory ledger uniformly reference `variantId`. Ideal for cosmetics shades, sizes, and pack quantities. |
| D2 | **Guest Checkout** | Support **both** registered customers and guest checkout. Guest orders require contact info (`name`, `email`, `phone`) and issue a cryptographically random `guestAccessToken` (stored hashed in DB) delivered via email / confirmation page. | Reduces purchase friction for a local shop while keeping order history and saved carts as benefits of registration. Guests can **never** look up orders by guessing `orderId` or `orderNumber`. |
| D3 | **Reservation Defaults** | Configurable via settings/env with initial defaults: **15 minutes** for `RAZORPAY` online payment, **24 hours** for `PAY_AT_STORE`. | Prevents online inventory hoarding while giving local shoppers a full day to collect. |
| D4 | **Tax Handling** | Configurable tax engine/settings (`taxMode`: `INCLUSIVE` / `EXCLUSIVE` / `NONE`, default rate or per-product tax class). No hardcoded GST assumptions. | Keeps calculations extensible pending accounting/CA confirmation. Order snapshots always record the applied `taxSnapshot` so past invoices stay immutable. |
| D5 | **Admin Roles** | Split administrative access into two roles: **`admin`** (full control) and **`staff`** (order preparation, pickup verification, and `PAY_AT_STORE` payment collection only). | Principle of least privilege. Staff can run the pickup counter without being able to alter product prices, adjust stock arbitrarily, view financial reports, or issue refunds. |
| D6 | **Cancellation & Refunds** | Clear policy-gated rules: customers may self-cancel unpaid `PENDING_PAYMENT` or `PAY_AT_STORE` orders before `READY_FOR_PICKUP` (or before `COLLECTED` per store policy). Paid online orders cannot be auto-refunded by customer self-service in v1 — customer submits a cancel request or contacts shop; **only `admin`** initiates Razorpay refunds. | Protects against accidental/abusive refunds and aligns with single-shop operations. Full rule matrix in [ORDER_LIFECYCLE.md](file:///d:/rup/docs/ORDER_LIFECYCLE.md). |
| D7 | **Batch & Expiry Tracking** | **Defer to Phase 2+ (post-v1).** Recommendation documented in §5 below. | Cosmetics expiry tracking (FEFO/FIFO picking, lot allocations per order line) adds significant operational and schema complexity not required to launch a single-store online pickup MVP. |
| D8 | **Notifications** | **Email notifications** included in initial scope (`notifications` module using an abstract email adapter, e.g., Resend / Postmark / SES / SMTP). SMS and WhatsApp explicitly deferred. | Order confirmation, guest tracking link, ready-for-pickup, cancellation, and expiry emails cover essential pickup UX with minimal cost and zero DLT/template bureaucracy. |
| D9 | **Store Payment Tenders** | Standardize `PAY_AT_STORE` collection tender enum to: **`CASH`**, **`UPI`**, **`CARD`**. | Clean counter reconciliation in daily sales reports. |
| D10 | **Low-Stock Thresholds** | Stored **per variant** (`product_variants.lowStockThreshold`, default `5`, configurable per variant or defaulted at creation). | Fast-moving lipsticks or travel packs can have higher thresholds than slow-moving luxury perfumes. |

---

## 2. Decisions Still Requiring Shop-Owner / Accountant Confirmation

These do **not** block Phase 1 backend scaffolding, but must be confirmed before Phase 3/6 production launch:
1. **Tax / Accounting Rules:** Are displayed retail prices tax-inclusive (MRP) or tax-exclusive? What tax breakdown (e.g., GST %, CGST/SGST, HSN codes, GSTIN) must appear on customer email receipts/invoices?
2. **Paid Order Customer Cancellation Cutoff:** Should customers be allowed to *request* cancellation of a paid `CONFIRMED` / `PACKING` order online (admin approves & refunds), or strictly call/visit the shop?
3. **Email Provider Choice:** Which transactional email provider/domain will be used in production (e.g., Resend, Brevo, AWS SES, or shop SMTP)?
4. **Pickup Code Enforcement:** Should staff be *required* to enter a short pickup PIN from the customer's email to mark an order `COLLECTED`, or is `orderNumber` + phone/name verification sufficient?
5. **Pay-at-Store Anti-Abuse Limits:** Maximum active unpaid `PAY_AT_STORE` orders per customer/phone/email (e.g., max 2–3 active reservations) to prevent stock hoarding.
6. **Batch/Expiry Regulatory Requirement:** Confirm whether local shop bookkeeping requires lot/expiry recording at checkout in v1 (see §5).

---

## 3. Summary of Schema Changes (vs. Phase 0)

| Collection | Change |
| --- | --- |
| `product_variants` *(new)* | Owns sellable attributes: `productId`, `sku` (unique), `label`, `optionValues` (e.g. `{ shade, size }`), `pricePaise`, `mrpPaise`, `stockQuantity`, `reservedQuantity`, `lowStockThreshold`, `images[]`, `isActive`, `isArchived`. |
| `products` *(updated)* | Becomes parent catalog item: drops `sku`, `pricePaise`, `mrpPaise`, `stockQuantity`, `reservedQuantity`, `lowStockThreshold`. Adds `hasVariants` (boolean), `optionNames[]` (e.g. `['shade', 'size']`), `defaultVariantId`, `taxClass` (optional). Keeps `images[]` as gallery fallback. |
| `users` *(updated)* | `role` enum expanded from `['customer', 'admin']` → `['customer', 'staff', 'admin']`. |
| `carts` *(updated)* | `items[]` now references `variantId` (required) + `productId` (for quick display/indexing). Guest carts live in client `localStorage` and validate server-side at checkout; merged on login. |
| `orders` *(updated)* | `userId` becomes nullable (`null` for guests). Adds `isGuestOrder`, `guestAccessTokenHash` (unique sparse, SHA-256), `guestAccessExpiresAt`, `taxSnapshot` (`{ mode, label, rateBps, taxablePaise, taxPaise }`). `items[]` snapshots include `variantId`, `variantLabel`, `optionValues`, `sku`. |
| `payments` *(updated)* | `method` enum for `STORE` provider standardized to `CASH`, `UPI`, `CARD`. |
| `inventory_transactions` *(updated)* | Adds `variantId` (required, indexed) alongside `productId` (denormalized ref for parent-level reports). |
| `store_settings` *(new)* | Singleton config document (seeded from env defaults): `onlineReservationTtlMinutes` (15), `pickupReservationTtlHours` (24), `taxMode` (`NONE`/`INCLUSIVE`/`EXCLUSIVE`), `defaultTaxRateBps` (0), `taxLabel`, `maxActiveGuestPickupOrders`. |

---

## 4. Summary of Architectural Changes (vs. Phase 0)

1. **New `notifications` module** (`server/src/modules/notifications/`): email adapter interface + template helpers. **Always invoked asynchronously after DB transactions commit** (never inside a MongoDB transaction).
2. **New `settings` module** (`server/src/modules/settings/`): reads/updates singleton `store_settings` (cached briefly in memory; `admin` only for writes).
3. **Variant-uniform Inventory & Checkout:** All stock checks, reservations, deductions, releases, and ledger entries operate on `product_variants._id` (`variantId`), sorted lexicographically by `variantId` inside transactions.
4. **Hardened Guest Order Access:** Guest confirmation returns a 1-time `guestAccessToken` (256-bit random hex) and emails a link containing that token. Only the **SHA-256 hash** is stored in MongoDB. `GET /api/v1/orders/guest` requires the valid token + `orderNumber` — guessing an `orderId` or `orderNumber` always returns `404`.
5. **Hardened `staff` RBAC boundary:** Express middleware explicitly separates `requireRole('admin')` from `requireRole('admin', 'staff')`. `staff` is strictly denied access to product pricing, inventory adjustments, reports, customer list management, settings, and refunds.
6. **Hardened Terminal & Late-Payment Guards:**
   - Explicit invariant: `orderStatus === 'COLLECTED'` is a **terminal state** for inventory release — neither cancellation nor expiry jobs may release stock for a collected order.
   - Late payment after expiry checks idempotently whether the `razorpayPaymentId` was already processed, attempts atomic re-reserve + commit on `product_variants`, and if out of stock marks `paymentStatus: 'REFUND_PENDING'` + `needsManualReview: true` without throwing or double-refunding.

---

## 5. Evaluation: Batch & Expiry Date Tracking

**Recommendation: Defer to a post-v1 phase.**

- **Why defer:** True batch/expiry tracking requires:
  - A `stock_batches` collection per variant (`batchCode`, `expiryDate`, `quantity`, `reservedQuantity`).
  - FEFO (First-Expired, First-Out) allocation during checkout reservation.
  - Recording which exact batch was picked by staff for every order line.
  - Receiving-stock workflows and expired-stock write-off jobs.
  - For a single physical shop, staff already visually check physical shelf expiration dates when packing pickup orders.
- **How we stay future-proof without over-engineering:**
  - Because `inventory_transactions` already tracks every variant delta with `reason` and timestamps, a future `stock_batches` layer can sit cleanly beneath `product_variants.stockQuantity` (where variant stock equals the sum of active non-expired batches) without changing customer checkout APIs or order snapshots.
- **Operational mitigation for v1:** Staff visually verify expiry date during the `PACKING` step before marking `READY_FOR_PICKUP`.

---

## 6. Remaining Risks & Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Guest checkout used to hoard stock via fake `PAY_AT_STORE` orders | Genuine shoppers see out-of-stock | Rate-limit `POST /orders` by IP + normalized email/phone; enforce configurable `maxActiveGuestPickupOrders` (e.g., 2) per phone/email; 24h auto-expiry |
| Guest loses confirmation email / `guestAccessToken` | Cannot view order status online | Staff/admin can look up by `orderNumber`/phone at the counter; optional rate-limited "resend order link" endpoint sends strictly to the email recorded on the order (never leaks order details in response) |
| Tax misconfiguration before launch | Incorrect totals/invoices | Default `taxMode: 'NONE'` (or confirmed store mode); display clear tax line breakdown only once accountant confirms; never hardcode GST |
| Email provider outage during checkout | Customer doesn't receive confirmation email | Email sends happen **after** order commit (never block or roll back checkout); failures are logged and retried/flagged cleanly |
| `staff` account accidentally gets elevated route access | Unauthorized refunds or price changes | Route-level automated RBAC tests asserting `403 Forbidden` for `staff` on every admin-only endpoint |
| Variant deletion or orphaned `defaultVariantId` | Broken product page | Enforce soft-archive only on variants; require at least one active variant for a product to appear in public catalog |
