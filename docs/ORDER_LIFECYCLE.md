# Order Lifecycle, Payment Lifecycle & Inventory Reservation

> **Phase 0 Deliverable** — State machines, atomic reservation rules, Razorpay webhook idempotency, expiration handling, and failure edge cases.

---

## 1. Separation of Concerns: Three Distinct Status Fields

To avoid ambiguous mega-enums, every order tracks **three orthogonal states**:

1. **`orderStatus`** — physical/fulfillment progress of the order in the shop.
2. **`paymentStatus`** — financial settlement status of the order.
3. **`reservationStatus`** — inventory lock state for the order's items.

### 1.1 `orderStatus` Values
| Status | Meaning |
| --- | --- |
| `PENDING_PAYMENT` | Online-payment order created; awaiting Razorpay capture before reservation expires |
| `CONFIRMED` | Order accepted for fulfillment (Razorpay paid, or Pay-at-Store reservation placed) |
| `PACKING` | Staff is gathering/packing items in the shop |
| `READY_FOR_PICKUP` | Packed and waiting at the counter for customer collection |
| `COLLECTED` | Handed to customer in-store (terminal success state) |
| `CANCELLED` | Cancelled by customer, admin, or system before collection |
| `EXPIRED` | Reservation window elapsed before payment (online) or pickup (pay-at-store) |

### 1.2 `paymentStatus` Values
| Status | Meaning |
| --- | --- |
| `PENDING` | Awaiting payment (Razorpay checkout incomplete or Pay-at-Store unpaid) |
| `PAID` | Money confirmed captured (Razorpay webhook verified) or collected at counter |
| `FAILED` | Last payment attempt failed (order may still be retryable until reservation expires) |
| `REFUND_PENDING` | Refund requested/initiated, awaiting provider confirmation |
| `REFUNDED` | Refund confirmed completed |
| `VOID` | No payment ever captured; order cancelled or expired |

### 1.3 `reservationStatus` Values
| Status | Meaning |
| --- | --- |
| `RESERVED` | `reservedQuantity` currently incremented on all order items |
| `COMMITTED` | Both `stockQuantity` and `reservedQuantity` decremented (inventory permanently sold) |
| `RELEASED` | `reservedQuantity` decremented due to cancellation before sale commitment |
| `EXPIRED` | `reservedQuantity` decremented by expiry sweep job |

> **Example of why separation matters:** A **Pay-at-Store** order ready at the counter has:  
> `orderStatus = READY_FOR_PICKUP`, `paymentStatus = PENDING`, `reservationStatus = RESERVED`.  
> A **paid Razorpay order** cancelled by the admin before pickup has:  
> `orderStatus = CANCELLED`, `paymentStatus = REFUND_PENDING`, `reservationStatus = COMMITTED` (refunding money does **not** automatically restock items; see §5.1).

---

## 2. Order State Machine

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT : Checkout (RAZORPAY)
    [*] --> CONFIRMED : Checkout (PAY_AT_STORE)

    PENDING_PAYMENT --> CONFIRMED : Payment captured (webhook)
    PENDING_PAYMENT --> CANCELLED : Customer/Admin cancels
    PENDING_PAYMENT --> EXPIRED : Reservation TTL elapsed

    CONFIRMED --> PACKING : Staff/Admin starts packing
    CONFIRMED --> READY_FOR_PICKUP : Staff/Admin marks ready
    CONFIRMED --> CANCELLED : Admin/policy cancel

    PACKING --> READY_FOR_PICKUP : Staff/Admin marks ready
    PACKING --> CANCELLED : Admin cancel

    READY_FOR_PICKUP --> COLLECTED : Staff/Admin verifies & marks collected
    READY_FOR_PICKUP --> EXPIRED : Pickup no-show (unpaid)
    READY_FOR_PICKUP --> CANCELLED : Admin cancel

    COLLECTED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

### Allowed Order Transitions Table
| From | To | Trigger / Actor | Side Effects |
| --- | --- | --- | --- |
| *(new)* | `PENDING_PAYMENT` | Customer / Guest (`RAZORPAY`) | Reserve variant stock (`RESERVED`), set `reservationExpiresAt` (default +15 min, configurable), create local `paymentStatus: PENDING` |
| *(new)* | `CONFIRMED` | Customer / Guest (`PAY_AT_STORE`) | Reserve variant stock (`RESERVED`), set `reservationExpiresAt` (default +24 h, configurable), `paymentStatus: PENDING` |
| `PENDING_PAYMENT` | `CONFIRMED` | System (Razorpay webhook / verified fetch) | `paymentStatus: PAID`, **commit variant stock** (`COMMITTED`, deduct `stockQuantity` & `reservedQuantity`). Queue confirmation email post-commit |
| `PENDING_PAYMENT` | `CANCELLED` | Customer / Guest (with token) / Admin | `paymentStatus: VOID`, release variant stock (`RELEASED`) |
| `PENDING_PAYMENT` | `EXPIRED` | System (Expiry job) | `paymentStatus: VOID`, release variant stock (`EXPIRED`). Queue expiry email post-commit |
| `CONFIRMED` | `PACKING` | Admin / Staff | Timestamp update |
| `CONFIRMED` | `READY_FOR_PICKUP` | Admin / Staff | Set `readyForPickupAt`, queue ready-for-pickup email post-commit |
| `PACKING` | `READY_FOR_PICKUP` | Admin / Staff | Set `readyForPickupAt`, queue ready-for-pickup email post-commit |
| `READY_FOR_PICKUP` | `COLLECTED` | Admin / Staff | Set `collectedAt`, `completedBy`. If `PAY_AT_STORE`: record store payment (`CASH`/`UPI`/`CARD`, `PAID`) & **commit variant stock** (`COMMITTED`) |
| `CONFIRMED` / `PACKING` / `READY_FOR_PICKUP` | `CANCELLED` | Admin (or Customer for **unpaid** `PAY_AT_STORE` before `READY_FOR_PICKUP` — see §2.1) | If `RESERVED` → release (`RELEASED`). If already `COMMITTED` → insert `RETURN_RESTOCK` ledger entry & increment `stockQuantity`. If `PAID` → set `REFUND_PENDING` (admin initiates refund) |
| `READY_FOR_PICKUP` (unpaid) | `EXPIRED` | System / Admin (no-show) | Release variant stock (`EXPIRED`), `paymentStatus: VOID` |

> **Terminal Invariant — Collected Orders Never Release Stock:**  
> `orderStatus === 'COLLECTED'` is a **hard terminal state**. Every cancellation, expiry, and stock-release query MUST include:
> ```js
> orderStatus: { $ne: 'COLLECTED' },
> reservationStatus: 'RESERVED',
> ```
> A collected order can never be cancelled, expired, or have its stock accidentally released. (Physical returns after pickup, if added later, must be modeled explicitly as a separate `RETURN_RESTOCK` workflow by `admin`.)

### 2.1 Customer Cancellation & Refund Policy Rules
| Order Type & State | Customer / Guest Self-Cancel? | Staff Can Cancel? | Admin Can Cancel? | Stock & Refund Effect |
| --- | --- | --- | --- | --- |
| `RAZORPAY` + `PENDING_PAYMENT` (unpaid) | Yes | No | Yes | `RELEASED`, `paymentStatus: VOID` |
| `PAY_AT_STORE` + `CONFIRMED` / `PACKING` (unpaid) | Yes | No | Yes | `RELEASED`, `paymentStatus: VOID` |
| `PAY_AT_STORE` + `READY_FOR_PICKUP` (unpaid) | Contact shop *(configurable)* | No (marks no-show/flag) | Yes | `RELEASED`, `paymentStatus: VOID` |
| `RAZORPAY` + `CONFIRMED` / `PACKING` / `READY_FOR_PICKUP` (**paid**) | **No auto-refund in v1** (request / contact shop) | **No** (no refund authority) | **Yes** | `paymentStatus: REFUND_PENDING` → admin triggers Razorpay refund → `REFUNDED` via webhook. **No auto-restock**; admin explicitly marks `RETURN_RESTOCK` only if items are physically held & sellable |
| Any `COLLECTED` order | No | No | No | Hard terminal invariant |

*(Whether customers may submit an online cancellation **request** on paid orders is flagged for shop-owner confirmation in `PHASE_0_1_DECISIONS.md` §2.)*

> **Stock Commit Timing Trade-off (Important):**  
> - For **`RAZORPAY`**, stock is **committed immediately when payment is captured** (before pickup), because the store has already taken the customer's money and those units are legally sold. Cancelling later restores stock via `RETURN_RESTOCK`.
> - For **`PAY_AT_STORE`**, stock stays **`RESERVED`** (still physically on hand, unavailable to other online buyers) until the customer actually pays and collects at the counter, at which point it transitions to **`COMMITTED`**. If they never show up, the reservation expires cleanly without inflating "sales" numbers.

---

## 3. Atomic Inventory Reservation & Overselling Prevention

Every sellable **`product_variants`** document stores two integer counters:
- `stockQuantity` — total physical units in the store for that variant/SKU.
- `reservedQuantity` — units currently held by active, uncommitted orders.
- `availableQuantity = stockQuantity - reservedQuantity` (computed, never stored).

### 3.1 Atomic Reserve (Inside MongoDB Transaction)
For each item `{ variantId, quantity }` in the order (sorted by `variantId` ascending to avoid deadlocks between concurrent multi-item orders):

```js
const updated = await ProductVariant.findOneAndUpdate(
  {
    _id: item.variantId,
    isActive: true,
    isArchived: false,
    $expr: {
      $gte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, item.quantity],
    },
  },
  { $inc: { reservedQuantity: item.quantity } },
  { new: true, session }
);

if (!updated) {
  throw new AppError('INSUFFICIENT_STOCK', 409, ...); // Aborts entire transaction!
}
```
Why this prevents overselling even when 50 customers click "Buy" simultaneously on the **last unit**:
1. MongoDB acquires a document-level write lock on the matched variant document.
2. The `$expr` condition is evaluated atomically with the `$inc` update.
3. Only the **first** transaction sees `availableQuantity >= 1` and increments `reservedQuantity` from `0` to `1`.
4. All other concurrent transactions receive `null`, throw `INSUFFICIENT_STOCK`, and roll back cleanly — zero negative availability, zero partial multi-item reservations.

### 3.2 Atomic Commit Sale (Inside Transaction)
Triggered on Razorpay `payment.captured` (when order is `RESERVED`) or on `PAY_AT_STORE` counter collection:
```js
const updated = await ProductVariant.findOneAndUpdate(
  {
    _id: item.variantId,
    stockQuantity: { $gte: item.quantity },
    reservedQuantity: { $gte: item.quantity },
  },
  { $inc: { stockQuantity: -item.quantity, reservedQuantity: -item.quantity } },
  { new: true, session }
);
```
Writes `inventory_transactions` entry: `type: 'COMMIT_SALE'`, `variantId`, `productId`, `stockDelta: -qty`, `reservedDelta: -qty`.

### 3.3 Atomic Release / Expiry (Inside Transaction)
Triggered **only** when order transitions from `orderStatus !== 'COLLECTED'` and `reservationStatus === 'RESERVED'` → `RELEASED` or `EXPIRED`:
```js
const updated = await ProductVariant.findOneAndUpdate(
  {
    _id: item.variantId,
    reservedQuantity: { $gte: item.quantity },
  },
  { $inc: { reservedQuantity: -item.quantity } },
  { new: true, session }
);
```
Writes `inventory_transactions` entry: `type: 'RELEASE'` or `'EXPIRE_RELEASE'`, `variantId`, `productId`, `stockDelta: 0`, `reservedDelta: -qty`.

### 3.4 Sorting Items to Prevent Write Conflicts
Before reserving, committing, or releasing items inside a transaction, always sort `items` by `variantId.toString()` lexicographically. This gives a consistent lock ordering and drastically reduces MongoDB `WriteConflict` transient transaction errors.

---

## 4. End-to-End Payment Flows

### 4.1 Razorpay Online Payment Flow

```mermaid
sequenceDiagram
    actor C as Customer
    participant FE as Storefront
    participant API as Express API
    participant DB as MongoDB (Replica Set)
    participant RZP as Razorpay

    C->>FE: Click "Pay Online"
    FE->>API: POST /api/v1/orders { paymentMethod: 'RAZORPAY' }
    API->>DB: Transaction: validate prices, atomic RESERVE stock, insert order (PENDING_PAYMENT) & payment (CREATED), clear cart
    DB-->>API: Order committed
    API->>RZP: orders.create({ amount: order.totalPaise, receipt: order.orderNumber })
    RZP-->>API: { id: razorpayOrderId }
    API->>DB: Save razorpayOrderId on payment record
    API-->>FE: { orderId, razorpayOrderId, amountPaise, keyId }

    FE->>RZP: Open Razorpay Checkout modal
    C->>RZP: Completes payment
    RZP-->>FE: { razorpay_order_id, razorpay_payment_id, razorpay_signature }

    par Webhook (Source of Truth)
        RZP->>API: POST /api/v1/webhooks/razorpay (signed raw body)
        API->>API: Verify HMAC-SHA256 signature
        API->>DB: Claim webhook_events.eventId (unique index)
        API->>DB: Transaction: verify amount, mark payment CAPTURED, order CONFIRMED/PAID, COMMIT_SALE stock
        API-->>RZP: 200 OK
    and Frontend UX Verification
        FE->>API: POST /api/v1/payments/razorpay/verify
        API->>API: Verify HMAC signature + read order status (or reconcile via RZP API if still pending)
        API-->>FE: Current order status
    end
```

**If `razorpay.orders.create` fails after reserving stock:**
- **Definite provider rejection (`4xx`):** Immediately run a fenced compensating MongoDB transaction that transitions a still-unpaid, still-reserved order to `CANCELLED` (`paymentStatus: 'VOID'`, `reservationStatus: 'RELEASED'`, `cancelledBy: 'SYSTEM'`, `cancelledReason: 'PAYMENT_GATEWAY_INIT_FAILED'`), marks the local payment `FAILED`, and calls `releaseVariants()` exactly once. Return `502 Bad Gateway`.
- **Ambiguous provider failure (timeout, network drop, `5xx`, malformed response):** Do **not** cancel the order or release stock (a Razorpay order may already exist remotely). Persist `initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION'`, flag `orders.needsManualReview: true`, block blind retries (`409`), and return `503 Service Unavailable`.

#### 4.1.1 Cancellation After Provider-Order Creation
- **Customer cancellation permitted?** **Yes**, while the order remains unpaid (`orderStatus: 'PENDING_PAYMENT'`, `paymentStatus: 'PENDING' | 'FAILED'`, `reservationStatus: 'RESERVED'`), even after `razorpayOrderId` has been persisted locally.
- **Provider limitation:** Razorpay's standard Checkout Orders API does **not** provide a cancel endpoint for already-created unpaid orders. A cancelled local order's `razorpayOrderId` may still exist on Razorpay until it is paid or ages out. No Razorpay cancellation call is assumed or implemented.
- **Local state on cancellation:** Inside one transaction, `orderStatus → 'CANCELLED'`, `paymentStatus → 'VOID'`, `reservationStatus → 'RELEASED'`, local payment `status → 'FAILED'`, and reserved stock is released once (`RELEASE` ledger entry).
- **If a customer later completes payment against that Razorpay order (Phase 3B.2 webhook policy):**
  - The system **must never** silently re-confirm, mark `COLLECTED`, or auto-re-reserve stock for a `CANCELLED` order (unlike an `EXPIRED` reservation, where automatic re-allocation may be attempted if stock remains available).
  - The webhook records the payment as `CAPTURED` (storing `razorpayPaymentId`), transitions `orders.paymentStatus → 'REFUND_PENDING'`, keeps `orders.orderStatus = 'CANCELLED'`, and flags `orders.needsManualReview = true` (alerting admin).
  - Admin reviews and issues a Razorpay refund via the manual refund workflow. Every captured rupee remains audited and no cancelled order can silently become paid/collected.

### 4.2 Pay-at-Store-Pickup Flow

```mermaid
sequenceDiagram
    actor C as Customer
    participant FE as Storefront
    participant API as Express API
    participant DB as MongoDB
    actor A as Admin / Shop Counter

    C->>FE: Select "Pay at Store Pickup"
    FE->>API: POST /api/v1/orders { paymentMethod: 'PAY_AT_STORE' }
    API->>DB: Transaction: validate prices, atomic RESERVE stock, insert order (CONFIRMED / PENDING / RESERVED), set reservationExpiresAt, clear cart
    API-->>FE: Order summary + orderNumber + pickup instructions

    A->>API: PATCH /admin/orders/:id/status -> PACKING -> READY_FOR_PICKUP
    C->>A: Visits shop, shares orderNumber / pickup code, pays via Cash/UPI/Card
    A->>API: POST /admin/orders/:id/collect { collectedMethod: 'UPI' }
    API->>DB: Transaction: mark payment CAPTURED, order COLLECTED/PAID, COMMIT_SALE stock
    API-->>A: Order completed
```

---

## 5. Crash-Safe Razorpay Webhook Recovery & Idempotency

1. **Raw Body Signature Check:** Mount `/api/v1/webhooks/razorpay` with `express.raw({ type: () => true, limit: '256kb' })` **before** global `express.json()` and outside `apiRateLimiter()`. Verify `X-Razorpay-Signature` against the exact raw request bytes using `crypto.createHmac('sha256', RAZORPAY_WEBHOOK_SECRET)` and **`crypto.timingSafeEqual`** (strictly separate from checkout `RAZORPAY_KEY_SECRET`). Reject invalid signatures with `401`.
2. **Event Identity & Payload Sanitization:** Require `x-razorpay-event-id` (`400 MISSING_EVENT_ID` if absent). Parse JSON strictly (`400 INVALID_JSON`) and extract only `payloadSummary` (minimal sanitized fields; no secrets, signatures, or card/bank PII).
3. **Fenced Lease-Based Atomic Claim (Crash-Safe):**
   - Every claim or reclaim generates a fresh, unique **`leaseToken`** (`crypto.randomUUID()`).
   - Attempt to **insert** into `webhook_events`:
     ```json
     {
       "provider": "RAZORPAY",
       "eventId": "...",
       "eventType": "...",
       "payloadSummary": { "...": "sanitized subset" },
       "processingStatus": "PROCESSING",
       "attemptCount": 1,
       "leaseToken": "<uuid-v4>",
       "lockedAt": "<now>",
       "leaseExpiresAt": "<now + 60s>"
     }
     ```
   - If receipt persistence fails with a non-`11000` error, propagate `500` — **never** acknowledge `200` for an unpersisted event.
   - On MongoDB duplicate key error (`code === 11000`), fetch the existing event and branch:
     - **`PROCESSED`, `IGNORED`, or `DEAD_LETTER`** → immediately return `200 OK` (`duplicate: true`; terminal for webhook delivery).
     - **`PROCESSING` with `leaseExpiresAt > now`** → another worker actively holds the lease. Return `503 Service Unavailable` so Razorpay retries if that worker dies before completing.
     - **`RECEIVED`**, **`PROCESSING` with `leaseExpiresAt <= now` (crashed/stalled worker)**, OR **`RETRYABLE_FAILED` (with `nextRetryAt <= now`)** → atomically reclaim via `findOneAndUpdate`, incrementing `attemptCount`, and writing a **new `leaseToken`**, `lockedAt`, and `leaseExpiresAt`.
4. **Supported Payment Events, Mandatory Validation & Conflict Protection:**
   - **Mandatory Validation (All Payment Events):** `payment.authorized`, `payment.failed`, `payment.captured`, and `order.paid` require a non-empty `razorpayPaymentId`, an **integer** `amount` equal to both `Payment.amountPaise` and `Order.totalPaise`, and `currency === 'INR'`. Missing, malformed, or mismatched values flag `Order.needsManualReview = true` and complete as `IGNORED` (`MISSING_PAYMENT_ID`, `INVALID_OR_MISSING_AMOUNT`, `AMOUNT_MISMATCH`, `CURRENCY_MISMATCH`) **before** any payment state change.
   - **Consistent Payment-ID Conflict Protection:** Across `payment.authorized`, `payment.failed`, `payment.captured`, and `order.paid`, if `Payment.razorpayPaymentId` already exists and differs from the incoming ID, the main payment status and ID are left untouched, `Order.needsManualReview = true` is set, and the event completes as `IGNORED` (`PAYMENT_ID_CONFLICT`). When unset, `payment.authorized` / `payment.failed` assign `razorpayPaymentId` atomically via conditional `findOneAndUpdate`.
   - **`payment.authorized`:** Advances `CREATED`/`PENDING`/`FAILED` → `AUTHORIZED` and sets `authorizedAt`. **Never** marks order `PAID` or commits inventory. Never regresses `CAPTURED`/`REFUND_PENDING`/`REFUNDED`. Same-ID retries are idempotent no-ops.
   - **`payment.failed`:** Advances `CREATED`/`PENDING`/`AUTHORIZED` → `FAILED` while keeping order `PENDING_PAYMENT`/`RESERVED`. Never regresses `CAPTURED`/`REFUND_PENDING`/`REFUNDED`. Same-ID retries are idempotent no-ops.
   - **`payment.captured` & `order.paid`:** Domain-level idempotent confirmation; share the same handler.
     - **Orphan provider order (`orphanProviderOrderIds`):** Never overwrites the accepted `razorpayOrderId` or `razorpayPaymentId`, and never marks the accepted payment as refunded. Deduplicates atomically by `razorpayPaymentId` (upgrading an earlier `authorized`/`failed` entry in place when captured). Captured orphan entries carry independent `refundStatus: 'PENDING_REVIEW'`; non-captured orphan events carry `refundStatus: 'NONE'`. Sets `Order.needsManualReview = true`, and sets `Order.paymentStatus: 'REFUND_PENDING'` **only** if the order is not already `PAID`/`REFUNDED`.
     - **Active `PENDING_PAYMENT`/`RESERVED` order:** Atomically updates order to `CONFIRMED`/`PAID`/`COMMITTED`, calls `commitVariants()` (`COMMIT_SALE`), and sets payment `CAPTURED`.
     - **Locally `CANCELLED` order:** Keeps `orderStatus: 'CANCELLED'`, records payment `CAPTURED`, sets `paymentStatus: 'REFUND_PENDING'` and `needsManualReview: true` (never re-confirms or commits stock).
     - **`EXPIRED` reservation (two-transaction fallback):** Transaction 1 attempts `reallocateAndCommitVariants()` (checks unreserved `stockQuantity - reservedQuantity >= qty` and decrements `stockQuantity` directly with `COMMIT_SALE`, `reservedDelta: 0`), setting `CONFIRMED`/`PAID`/`COMMITTED`. On `INSUFFICIENT_STOCK`/`VARIANT_UNAVAILABLE`, Transaction 1 aborts cleanly and Transaction 2 preserves `EXPIRED`/`EXPIRED`, records payment `CAPTURED`, and sets `paymentStatus: 'REFUND_PENDING'` + `needsManualReview: true`.
     - **Unexpected/terminal state (e.g., `COLLECTED`):** Flags `needsManualReview: true` and marks `IGNORED`.
5. **Domain-Level Idempotency Before Side Effects:** Already-captured payments (`CAPTURED`/`REFUND_PENDING`/`REFUNDED`) with matching `razorpayPaymentId` and settled order `paymentStatus` complete as `PROCESSED` without repeating stock mutations.
6. **Amount & Currency Verification:** Confirm `webhookAmount === payment.amountPaise === order.totalPaise` and `currency === 'INR'`. Mismatches never confirm the order — mark `needsManualReview: true`, complete event as `IGNORED` (fenced by `leaseToken`), and return `200 OK`.
7. **Fenced Transactional Commit (Transaction Boundary):**
   - Execute payment/order/inventory mutations **and** the final `webhook_events` status transition (`processingStatus: 'PROCESSED' | 'IGNORED'`, `processedAt: now`) inside the **same MongoDB transaction**, guarded by:
     ```js
     const updated = await WebhookEvent.findOneAndUpdate(
       { _id: eventId, processingStatus: 'PROCESSING', leaseToken },
       { $set: { processingStatus: finalStatus, processedAt: now, leaseToken: null, leaseExpiresAt: null, nextRetryAt: null } },
       { new: true, session }
     ).lean();
     if (!updated) throw new AppError('WEBHOOK_LEASE_LOST', ..., 409); // Aborts entire transaction!
     ```
   - **Why this closes the race:** Even if Worker A stalls, its lease expires, and Worker B reclaims the event with a new `leaseToken`, Worker A's fenced update matches **0 documents** and rolls back its entire domain transaction. Worker B remains the sole authoritative writer.
8. **Fenced Failure Handling:**
   - On transient error (DB conflict, timeout), update `webhook_events` **only** if `{ _id, processingStatus: 'PROCESSING', leaseToken }`:
     - Set `processingStatus = 'RETRYABLE_FAILED'`, `nextRetryAt` (exponential backoff: `60s * 2^(n-1)`, capped at `30m`), `lastError`, clear `leaseToken`/`leaseExpiresAt`, return `503 Service Unavailable`.
     - If `attemptCount >= MAX_WEBHOOK_ATTEMPTS` (`5`) → set `DEAD_LETTER`, log error for admin alert, return `200 OK`.
   - If the fenced failure update matches `0` docs, log lease loss and do **not** overwrite the newer worker's state.
9. **Background Scheduling (`jobs/scheduler.js`, `jobs/expireReservations.job.js`, `jobs/reconcilePayments.job.js`):**
   - `expireOverdueReservations()`: runs sequentially on the same single-timer scheduler using the configured bounded `batchSize` (transactions and conditional inventory releases remain inside `expireReservations.job.js`).
   - `reconcileWebhookEvents()`: sweeps `RECEIVED`, due `RETRYABLE_FAILED`, and stale `PROCESSING` (`leaseExpiresAt <= now`) events using the exact same fenced `claimNextWebhookEvent` + `processClaimedWebhookEvent` flow.
   - `reconcileAmbiguousInitiations()`: uses bounded pagination (`count` up to `100`, `skip`, default `maxPages = 10`) over verified SDK method `razorpay.orders.all({ receipt, count, skip })` **outside** any MongoDB transaction for `UNKNOWN_PENDING_RECONCILIATION` payments missing `razorpayOrderId`. Deduplicates matches by order ID across pages; stops early if `>1` match or marks incomplete if `maxPages` is hit with a full last page. Only a proven-unique single exact match (`receipt`, integer `amount === order.totalPaise`, `currency === 'INR'`) attaches `razorpayOrderId` under an order-level write lock (**without** clearing `Order.needsManualReview`, preserving any unrelated warnings). Incomplete, failed, `0`, or `>1` results retain `UNKNOWN_PENDING_RECONCILIATION` + `needsManualReview: true` and **never** call `orders.create()`.
   - `reconcileOrphanProviderOrders()`: queries verified SDK method `razorpay.orders.fetchPayments(orphanOrderId)` **outside** any MongoDB transaction. Exact-match captured payments are recorded/upgraded atomically in `orphanPaymentDetails` with `refundStatus: 'PENDING_REVIEW'` (never overwriting accepted identifiers or duplicating entries), setting `needsManualReview: true` and `paymentStatus: 'REFUND_PENDING'` only if the order is not already `PAID`/`REFUNDED`.
   - `reconcileRefunds()`: reconciles both accepted and orphan refunds in `REQUESTED`, `UNKNOWN_PENDING_RECONCILIATION`, or `PROCESSING` using bounded pagination over `razorpay.payments.fetchMultipleRefund(paymentId, { count, skip })` **outside** any MongoDB transaction. Matches by exact amount, `INR`, payment ID, and correlation marker (`receipt` / `notes.refundIdempotencyKey`) when `razorpayRefundId` is unset (or exact `razorpayRefundId` when set). Only a single correlated match attaches/advances status; `0`, `>1`, amount-only, incomplete, or errored results preserve `UNKNOWN_PENDING_RECONCILIATION` + `needsManualReview: true` and update `refundLastCheckedAt` — never calling `payments.refund()`.
   - **Scheduler Deployment (`jobs/scheduler.js`):** Runs `expireOverdueReservations`, `reconcileWebhookEvents`, `reconcileAmbiguousInitiations`, `reconcileOrphanProviderOrders`, `reconcileRefunds`, and `processNotificationBatch` sequentially on **one** timer with an in-process overlap guard (`activeRun`), bounded batch sizes (`RECONCILIATION_BATCH_SIZE`), per-task error isolation, and graceful shutdown (`stop()` clears interval and awaits active cycle before MongoDB disconnect). In multi-instance deployments, set `RECONCILIATION_ENABLED=false` on secondary API replicas (run a single dedicated scheduled process) until a distributed scheduler lease is introduced.

### 5.2 Transactional Email Outbox & Delivery Policy (`modules/notifications/`)

- **Outbox Atomicity:** All 10 email events (`ORDER_CONFIRMED_ONLINE`, `ORDER_CONFIRMED_PAY_AT_STORE`, `PAYMENT_SUCCEEDED`, `PAYMENT_FAILED`, `ORDER_CANCELLED`, `ORDER_READY_FOR_PICKUP`, `ORDER_COLLECTED`, `REFUND_INITIATED`, `REFUND_COMPLETED`, `REFUND_FAILED`) are enqueued via `$setOnInsert` upsert inside the **same MongoDB transaction** as their authoritative domain state change. Rolled-back transactions roll back their outbox rows; duplicate webhooks/reconciliations/callback retries never throw `11000` or duplicate emails. `REFUND_FAILED` is enqueued **only** on definitive `4xx` rejection or authoritative provider `failed` status — **never** on `UNKNOWN_PENDING_RECONCILIATION`.
- **Worker, Attempt-Limit Guard & Lease Fencing:** `processNotificationBatch()` skips immediately when `EMAIL_ENABLED=false` (leaving rows `PENDING` without disrupting commerce). When enabled, it first runs bounded `failExhaustedNotifications()` to atomically transition `PENDING`, `RETRY_PENDING`, and **expired** `PROCESSING` records with `attemptCount >= maxAttempts` to `FAILED` (`lastErrorCode: 'MAX_ATTEMPTS_EXHAUSTED'`, clearing lease fields and `nextRetryAt`, preserving `lastOutcomeAmbiguous`, and never touching active unexpired leases). `claimNextNotification()` strictly enforces `$expr: { $lt: ['$attemptCount', '$maxAttempts'] }`, so exhausted expired leases can never be reclaimed or re-sent. Eligible due records are claimed with a unique UUID `leaseToken` (`60s` lease), sent strictly **outside** MongoDB transactions via the isolated Resend REST adapter (passing `Idempotency-Key`), and updated fenced by `{ _id, status: 'PROCESSING', leaseToken }`.
- **Retries & Ambiguity:** Transient errors (`429` honoring `Retry-After`, `5xx`, timeouts, network errors) become `RETRY_PENDING` with exponential backoff (`30s` base, `30m` cap) plus jitter up to `EMAIL_MAX_ATTEMPTS` (default `5`). Permanent errors (`401`/`403` auth, `400`/`422` invalid recipient/request) become `FAILED` immediately. Timeouts/5xx set `lastOutcomeAmbiguous: true` — external email delivery cannot be strictly guaranteed exactly-once after an ambiguous timeout even when sending `Idempotency-Key`.
- **Operational Recovery:** Admins inspect delivery health via `GET /api/v1/admin/notifications`. To safely replay a verified `FAILED` notification after fixing the root cause (e.g., invalid API key), update that document in MongoDB to `status: 'RETRY_PENDING'`, `attemptCount: 0`, `nextRetryAt: new Date()`, `leaseToken: null`, `leaseExpiresAt: null`. To pause email without stopping commerce, set `EMAIL_ENABLED=false`.

---

### 5.1 Refund Lifecycle, Provider Idempotency Limits & Inventory Rule

> **Important Provider Constraint — No Assumed Razorpay Refund Idempotency:**  
> Do **not** treat `notes`, `receipt`, or MongoDB's unique `refundIdempotencyKey` index as proof of provider-side idempotency on Razorpay's standard Refund API.
> - MongoDB's unique `refundIdempotencyKey` prevents **concurrent local** duplicate refund calls.
> - Passing `notes.refundIdempotencyKey` (and optional `receipt`) provides a **correlation marker** for reconciliation — it does **not** guarantee Razorpay will deduplicate a second HTTP `POST` after an ambiguous network timeout.

1. **Admin Authorization:** Only `role === 'admin'` may initiate refunds (`POST /admin/orders/:orderId/refund`). `staff` always receives `403 Forbidden`.
2. **Persist Refund Request *Before* External Call:** Inside a MongoDB transaction, atomically verify the payment is `CAPTURED` and `refundStatus` is `'NONE'` (or explicitly cleared for retry after reconciliation), then set:
   - `payments.refundStatus = 'REQUESTED'`
   - `payments.refundIdempotencyKey = uuid()` (unique sparse index prevents concurrent local double-refunds)
   - `payments.refundRequestedBy = req.user.id`, `refundRequestedAt = now`, `refundReason`
   - `orders.paymentStatus = 'REFUND_PENDING'`
3. **Call Razorpay Refunds API Outside Transaction:** Invoke `razorpay.payments.refund(razorpayPaymentId, { amount: amountPaise, receipt: refundIdempotencyKey, notes: { orderId, refundIdempotencyKey } })`.
4. **Handle Responses:**
   - **Created (valid response):** Requires `id` (non-empty string), exact `payment_id` match, integer `amount` exactly equal to the expected full refund amount, and `currency === 'INR'`. Missing, malformed, or mismatched fields are treated as **ambiguous** (`UNKNOWN_PENDING_RECONCILIATION`, `refundIdempotencyKey` preserved, no refund ID attached, `orders.needsManualReview = true`, no auto-retry). On valid response, save `razorpayRefundId` and set `refundStatus = 'PROCESSING'`. Final `REFUNDED` transition happens via `refund.processed` webhook (or reconciliation).
   - **Timeout / Network Error / Ambiguous `5xx`:** Do **not** blindly issue another refund request. Set `refundStatus = 'UNKNOWN_PENDING_RECONCILIATION'`, flag `orders.needsManualReview = true`, and hand off to reconciliation (step 5).
   - **Definitive `4xx` Validation/Business Rejection:** Set `refundStatus = 'FAILED'`, store `refundFailureReason`, alert admin.
5. **Ambiguous Timeout Reconciliation (`reconcileRefunds`):**
   - Queries Razorpay's refunds list for the payment via `razorpay.payments.fetchMultipleRefund(razorpayPaymentId, { count, skip })` with bounded pagination (`pageSize = 100`, `maxPages = 10`) and updates `refundLastCheckedAt`.
   - Matches candidates strictly by **exact `payment_id === target.razorpayPaymentId`** (missing `payment_id` never qualifies), integer **`amountPaise`**, `INR`, AND correlation marker (`notes.refundIdempotencyKey` or `receipt`) when `razorpayRefundId` is unset (or exact `razorpayRefundId` + exact `payment_id` + amount + `INR` when already attached). Missing/mismatched fields on an attached refund record flag `needsManualReview: true` without advancing status.
   - **Exactly 1 correlated match found:** Attach `razorpayRefundId` atomically inside a short transaction (without clearing unrelated `needsManualReview`), transitioning to `PROCESSING` (or `PROCESSED` / `REFUNDED` for accepted payments only; orphan refunds update only `orphanPaymentDetails[]`).
   - **>1 matching refunds, amount-only match without correlation, incomplete pagination, or provider error:** Keep `UNKNOWN_PENDING_RECONCILIATION` + `needsManualReview: true`. Never auto-retry.
   - **0 matching refunds found:** Keep `UNKNOWN_PENDING_RECONCILIATION` (and promote stale `REQUESTED` after `2m`), set `refundLastCheckedAt`, and flag `needsManualReview: true`.
6. **When Retry Is Safe vs. Mandatory Manual Review:**
   | State | Auto-Retry? | Admin Action |
   | --- | --- | --- |
   | `REQUESTED` (in flight or crashed before HTTP response) | **No** | Wait / reconcile first; stale `REQUESTED` promotes to `UNKNOWN_PENDING_RECONCILIATION` |
   | `UNKNOWN_PENDING_RECONCILIATION` (reconciled, `refundLastCheckedAt != null`) | **No** | Blocked (`409`) unless admin explicitly sends `confirmRetryAfterReconciliation: true` after verifying in Razorpay Dashboard |
   | `UNKNOWN_PENDING_RECONCILIATION` (not yet reconciled / `>1` matches) | **No** | **Mandatory reconciliation & manual review** |
   | `FAILED` (definitive `4xx` rejection, never created at Razorpay) | No | Safe for admin to fix cause and trigger a new refund request |
   | `PROCESSING` / `PROCESSED` | **Never** | Already created at Razorpay; wait for/verify `refund.processed` |
7. **Webhook `refund.processed` Idempotency & Independent Orphan Refunds:** Processed via §5 fenced lease-based flow; validates `id`, `payment_id`, exact integer full-refund `amount`, and `currency === 'INR'`. When local `razorpayRefundId` is unset (`REQUESTED`/`UNKNOWN_PENDING_RECONCILIATION`), requires matching `receipt` or `notes.refundIdempotencyKey`. Accepted refunds update `Payment.status = 'REFUNDED'`, `refundStatus = 'PROCESSED'`, and `Order.paymentStatus = 'REFUNDED'`. Orphan refunds update **only** the matched `orphanPaymentDetails[]` subdocument — never modifying accepted payment identifiers, accepted `refundStatus`, or `Order.paymentStatus`.
8. **Strict Refund Inventory Rule:** Issuing a refund **never automatically restocks** inventory.
   - If the order was **never collected** (`orderStatus !== 'COLLECTED'`) and the items are still physically held unopened in the shop, `admin` explicitly confirms restock (creating a `RETURN_RESTOCK` ledger entry).
   - If the order is **`COLLECTED`**, the terminal invariant holds — stock is never auto-released or auto-cancelled; any physical return after handover requires separate inspection and an explicit `admin` `RETURN_RESTOCK` adjustment.

---

## 6. Reservation Expiration Job

- Runs every **1–2 minutes** (configurable).
- Queries orders where:
  ```json
  { "reservationStatus": "RESERVED", "reservationExpiresAt": { "$lte": "$$NOW" } }
  ```
- Processes orders in small batches (e.g., 25 at a time).
- For **each** order inside a transaction:
  1. Re-reads and conditionally updates the order:
     ```js
     const order = await Order.findOneAndUpdate(
       {
         _id: candidateId,
         orderStatus: { $ne: 'COLLECTED' },
         reservationStatus: 'RESERVED',
         reservationExpiresAt: { $lte: now },
         paymentStatus: { $in: ['PENDING', 'FAILED'] },
       },
       {
         $set: {
           orderStatus: 'EXPIRED',
           paymentStatus: 'VOID',
           reservationStatus: 'EXPIRED',
           cancelledBy: 'SYSTEM',
           cancelledReason: 'RESERVATION_EXPIRED',
         },
       },
       { new: true, session }
     );
     if (!order) return; // Already paid, cancelled, or processed by another worker
     ```
  2. Releases `reservedQuantity` on every item and writes `EXPIRE_RELEASE` ledger entries.
- **Safety across multiple API instances:** Because the conditional update requires `reservationStatus === 'RESERVED'`, only **one** worker can ever win and release the stock.

---

## 7. Failure Scenarios & Edge Cases

| Scenario | How the System Handles It |
| --- | --- |
| **Webhook arrives before frontend `/verify`** | Webhook commits payment & stock cleanly. When `/verify` arrives, it sees `orderStatus: CONFIRMED, paymentStatus: PAID` and returns success without double-deducting. |
| **Webhook delayed / frontend `/verify` arrives first** | `/verify` verifies signature; if order is still `PENDING_PAYMENT`, it can fetch authoritative payment status from Razorpay REST API and run the **exact same idempotent commit service**. Later webhook is a safe no-op. |
| **Duplicate / concurrent webhook delivered** | `webhook_events` unique index + lease (`leaseExpiresAt`) guarantee safe deduplication; active unexpired leases return `503` (so Razorpay retries if worker crashes). |
| **Server crashes after claiming webhook** | Stale `PROCESSING` event (`leaseExpiresAt <= now`) is reclaimed atomically by the next retry or `reconcilePayments.job.js`. |
| **Customer pays *after* reservation already expired (hardened)** | 1. Check idempotently if `razorpayPaymentId` was already recorded as `CAPTURED` (if yes → no-op).<br>2. Inside transaction, if `orderStatus === 'EXPIRED'` and `reservationStatus === 'EXPIRED'`, attempt atomic direct check & deduction on every variant (`stockQuantity - reservedQuantity >= qty`).<br>3. **If all variants still available:** decrement `stockQuantity` directly, transition order to `CONFIRMED` / `PAID` / `COMMITTED`, log `COMMIT_SALE` (with reason `'LATE_PAYMENT_REALLOCATED'`), send confirmation email post-commit.<br>4. **If any variant is out of stock:** transaction rolls back the stock writes; record payment as `CAPTURED`, set order `paymentStatus: 'REFUND_PENDING'`, `needsManualReview: true`, send admin alert email so admin can issue a Razorpay refund cleanly. Never leave a captured payment invisible or double-refunded. |
| **Razorpay payment amount mismatch** | Refuse to mark `CONFIRMED`. Record anomaly, set `needsManualReview: true`, return `200` (so Razorpay stops retrying identical bad payload) and alert admin immediately. |
| **Customer double-clicks "Place Order"** | Scoped compound unique index `{ idempotencyScope, idempotencyKey }` catches concurrent duplicates: loser aborts transaction, verifies `idempotencyRequestHash`, and returns the winning order (or `409` if payload changed). |
| **Product price edited while customer is viewing cart** | Cart hydrates live DB price; checkout reads current DB price inside transaction and returns exact payable amount. (Optional UX enhancement: accept optional `expectedTotalPaise` from UI and return `409 PRICE_CHANGED` if it differs so customer can confirm the new price.) |
| **Admin deletes/archives a product that's in an existing order** | Hard deletes blocked; soft-archive sets `isArchived: true`. Historical orders remain intact via embedded snapshots. |
| **Admin tries to lower `stockQuantity` below `reservedQuantity`** | Atomic `$expr` guard rejects the adjustment with `409 Conflict`, explaining how many units are currently reserved by active orders. |
| **MongoDB `WriteConflict` / transient transaction error** | Mongoose `session.withTransaction()` automatically retries transient transaction errors. All service code inside the callback must be free of external side effects. |
| **Customer no-show on Pay-at-Store order** | Expiry job or admin marks `EXPIRED` and releases `reservedQuantity` back to available inventory. |
| **Process crashes mid-Cloudinary upload** | Upload happens before saving DB product reference. Document cleanup strategy (periodic orphan check or admin delete). |
| **Email provider outage after order commit** | Email dispatch always runs **after** transaction commit (never inside DB transaction). Failures are logged cleanly and do not roll back a paid or reserved order. |
| **Attempt to cancel or expire a `COLLECTED` order** | Blocked at DB query level (`orderStatus: { $ne: 'COLLECTED' }`). Stock can never be released after physical handover. |
