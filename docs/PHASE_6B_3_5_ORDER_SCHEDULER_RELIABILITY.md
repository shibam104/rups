# Phase 6B.3.5 — Order Operations & Multi-Instance Scheduler Reliability

**Status:** Implemented — Pending Review (updated by Phase 6B.3.5.1 graceful-shutdown lease preservation; do not begin Phase 6B.3.6 until approved)  
**Scope:** Findings `ORDER-001`, `SCHED-001`, and Mongoose 9 `{ new: true }` → `{ returnDocument: 'after' }` cleanup only. Zero dependency/lockfile/Node-engine changes, zero storefront changes, zero Razorpay/webhook/refund/inventory/media/auth/rate-limit/logger business-logic changes, and zero Admin Media Picker or `maxActiveCustomerPickupOrders` Settings UI changes.

---

## 1. Findings Addressed & Existing Implementation Inspected

| Finding | Verified Pre-Fix State | Remediation |
|---|---|---|
| **`ORDER-001`** | `getAdminOrderById()` called `formatOrder(order, payments)`, returning only lean payment fields (`id`, `provider`, `method`, `amountPaise`, `currency`, `status`, `refundStatus`, `capturedAt`, `recordedBy`, `createdAt`) to both `admin` and `staff`, omitting provider IDs, refund reconciliation timestamps/failures, and orphan payment metadata. `customerSnapshot.email` was hidden only in the frontend for `staff`. | Role-scoped `formatPayment()` / `formatOrder()` in `server/src/modules/orders/order.service.js` driven by `req.user.role` from `order.controller.js`. `admin` receives full non-secret operational payment/refund/orphan metadata (excluding lease tokens, idempotency keys, and secrets); `staff` receives lean pickup fields without provider/reconciliation/orphan metadata or `customerSnapshot.email`. Customer/guest serializers remain unchanged. Added read-only Admin-only Provider & Reconciliation section in `OrderDetailPage.jsx`. |
| **`SCHED-001`** | `server/src/jobs/scheduler.js` relied solely on an in-process `activeRun` boolean and operator discipline (`RECONCILIATION_ENABLED=false` on secondary replicas). | Added MongoDB distributed scheduler lease (`scheduler_leases`, 17th model in `server/src/config/indexes.js`) with atomic acquisition, unique `leaseToken` fencing, periodic heartbeat renewal, mid-cycle lease-loss abort, fenced release, and fail-closed acquisition error handling, while preserving local `activeRun` overlap protection and existing per-record job fencing. |
| **Mongoose 9 deprecation** | `70` `{ new: true }` occurrences across `17` files under `server/src/` emitted `[MONGOOSE] Warning: the 'new' option for findOneAndUpdate() and findOneAndReplace() is deprecated`. | Verified every occurrence was inside `findOneAndUpdate`/`findByIdAndUpdate`/`findOneAndReplace` and replaced all `70` with `{ returnDocument: 'after' }`. Remaining `{ new: true }` in `server/src/`: **`0`**. Emitted Mongoose deprecation warnings during full test suite: **`0`**. |

---

## 2. Workstream 1 — `ORDER-001`: Admin Order Detail DTO & Visibility

### Backend Serialization (`server/src/modules/orders/order.service.js`)
- `GET /api/v1/admin/orders/:orderId` passes `req.user?.role` to `getAdminOrderById(orderId, actorRole)`.
- **Admin (`role === 'admin'`)** receives existing order/payment fields plus persisted operational fields from `payment.model.js`:
  - Provider IDs: `razorpayOrderId`, `razorpayPaymentId`, `razorpayRefundId` (default `null`)
  - Initiation/reconciliation: `initiationStatus` (`'IDLE'`), `initiationAttemptCount` (`0`), `initiationLastError` (`null`), `reconciliationLastCheckedAt` (`null`), `authorizedAt` (`null`)
  - Refund lifecycle: `refundRequestedAt`, `refundRequestedBy`, `refundReason`, `refundAttemptCount`, `refundLastCheckedAt`, `refundProcessedAt`, `refundFailureReason`
  - Failure context: `failureCode`, `failureDescription`
  - Orphan activity: `orphanProviderOrderIds` (`[]`) and `orphanPaymentDetails[]` (`razorpayOrderId`, `razorpayPaymentId`, `amountPaise`, `currency`, `method`, `status`, `refundStatus`, `razorpayRefundId`, `refundRequestedAt`, `refundRequestedBy`, `refundReason`, `refundAttemptCount`, `refundLastCheckedAt`, `refundProcessedAt`, `refundFailureReason`, `capturedAt`, `recordedAt`)
- **Explicitly excluded even for Admin:** `initiationLeaseToken`, `refundIdempotencyKey`, `orphanPaymentDetails[].refundIdempotencyKey`, `guestAccessTokenHash`, refresh tokens, webhook signatures, and secrets.
- **Staff (`role === 'staff'`):** Lean `payments[]` only (no provider IDs, initiation/reconciliation fields, refund timestamps/failures, or orphan arrays) and `customerSnapshot: { name, phone }` (no `email` — enforced at backend boundary).
- **Customer & Guest (`GET /orders/:orderId`, `GET /orders/guest`, `GET /orders`):** Unchanged lean serializer; zero provider-internal/reconciliation/orphan fields exposed.

### Admin Frontend (`apps/admin/src/pages/OrderDetailPage.jsx`)
- Added a read-only **Provider & Reconciliation Details (Admin Only)** section rendered exclusively when `isAdmin` is true.
- Displays provider IDs, initiation status/attempts/error, reconciliation & refund timestamps, refund failure note, `orphanProviderOrderIds`, and `orphanPaymentDetails[]` table with safe `—` and empty-state copy.
- Added `PENDING_REVIEW` meta entry to `REFUND_STATUS_META` in `orderConstants.js`.
- No refund initiation button or new payment action was added. Staff never sees the section.

---

## 3. Workstream 2 — `SCHED-001`: Multi-Instance Scheduler Coordination

### Architecture Decision: MongoDB Distributed Scheduler Lease (Option 2)
- Evaluated **Option 1 (dedicated Render worker process)** vs. **Option 2 (MongoDB distributed scheduler lease)**.
- **Selected Option 2** because:
  1. It requires zero new paid infrastructure (no Redis and no mandatory second Render Background Worker service).
  2. It enforces global mutual exclusion inside MongoDB itself, protecting against duplicate execution even if multiple API replicas accidentally run with `RECONCILIATION_ENABLED=true`.
  3. Operators can still run `RECONCILIATION_ENABLED=false` on API replicas and dedicate one worker process if desired later.

### Lease Model & Index Registry (`server/src/jobs/schedulerLease.model.js`)
- Collection: `scheduler_leases` (17th model registered in `ALL_MODELS` in `server/src/config/indexes.js`).
- Fields: `_id` (`String`, e.g. `'reconciliation_scheduler'`), `ownerId`, `leaseToken` (UUID fencing token), `acquiredAt`, `renewedAt`, `expiresAt`.
- Index: `{ expiresAt: 1 }` (non-TTL index for diagnostics/expiry inspection; avoids churn/delete races).

### Execution, Renewal, Fencing & Failure Model
1. **Atomic acquisition (`acquireSchedulerLease`):**
   - Attempts `findOneAndUpdate({ _id: leaseName, expiresAt: { $lte: now } }, { $set: { ownerId, leaseToken, acquiredAt, renewedAt, expiresAt } })`.
   - If not matched (first boot on clean DB), attempts `create(...)`; catches `E11000` cleanly as `{ acquired: false, reason: 'held_by_other' }`.
   - Strictly one instance acquires the lease even during simultaneous cold starts.
2. **Heartbeat renewal (`renewSchedulerLease`):**
   - Periodic timer runs every `Math.max(1_000, Math.floor(leaseMs / 3))` (default every `40s` for `RECONCILIATION_LEASE_MS=120000`).
   - Conditionally matches `{ _id: leaseName, leaseToken, expiresAt: { $gt: now } }`; stale owners can never extend a newer owner's lease.
   - If renewal returns `renewed: false` or throws, `leaseLost = true` is set immediately and no further tasks in the cycle start.
3. **Fenced release (`releaseSchedulerLease`):**
   - Runs in `finally` filtering `{ _id: leaseName, leaseToken }`; stale owners cannot clear a newer owner's lease.
4. **Fail-closed error handling:**
   - If `acquireSchedulerLease()` throws (e.g. DB outage), the cycle returns `{ skipped: 'lease_error' }` and runs **no** jobs.
5. **Graceful shutdown lease preservation *(Phase 6B.3.5.1)*:**
   - `stopped` controls whether new scheduled ticks, manual `triggerRun()` calls, or *subsequent* tasks in the current cycle may start.
   - A cycle-local `cycleFinished` flag controls the heartbeat timer independently: while an already-started task is draining during `stop()`, its heartbeat **continues renewing** the lease until the task finishes.
   - Only after the active task settles does `executeCycle()`'s `finally` block set `cycleFinished = true`, clear the heartbeat interval, await any in-flight `activeRenewalPromise`, and conditionally release its own `leaseToken`.
   - If a shutdown exceeds the process forced-exit timeout (`10s` in `server.js`), the process terminates and normal lease-expiry recovery takes over. The forced-exit timeout is unchanged.
6. **Existing job safeguards preserved:**
   - Local `activeRun` overlap guard remains intact (`{ skipped: 'overlap' }`).
   - Webhook claims, refund reconciliation, reservation expiry, media deletion recovery, and notification workers retain all existing record-level fencing/idempotency guarantees.

### Deployment & Operations Configuration
- Environment variables:
  - `RECONCILIATION_ENABLED` (default `true`): Enables the scheduler loop on this process. With the MongoDB distributed lease, running `true` on multiple API replicas is coordinated globally; optionally set `false` on ordinary API replicas to keep a single dedicated worker.
  - `RECONCILIATION_INTERVAL_MS` (default `60000`, `10000..3600000`): Tick interval.
  - `RECONCILIATION_BATCH_SIZE` (default `20`, `1..100`): Bounded items per task.
  - `RECONCILIATION_LEASE_MS` (default `120000`, `15000..600000`): Distributed lease TTL (`heartbeat = floor(leaseMs / 3)`).
- **Crash recovery:** If the active scheduler crashes, its lease expires after `RECONCILIATION_LEASE_MS` (max 2 min by default), and another live replica acquires it cleanly on its next tick.
- **Detecting an inactive scheduler:** Operators should alert if `scheduler_leases` (`_id: 'reconciliation_scheduler'`) has `expiresAt` in the past for >2× `RECONCILIATION_INTERVAL_MS` or if `"Reconciliation cycle finished"` logs stop arriving.
- **API scaling:** API instances can be scaled horizontally without changing scheduler safety; all replicas contend on `reconciliation_scheduler` and only the single lease holder executes each cycle.

---

## 4. Workstream 3 — Mongoose 9 `{ new: true }` Cleanup

Replaced **70** verified `findOneAndUpdate`/`findByIdAndUpdate`/`findOneAndReplace` `{ new: true }` options with `{ returnDocument: 'after' }` across **17** files in `server/src/`:

- `jobs/expireReservations.job.js` (`1`)
- `jobs/reconcilePayments.job.js` (`4`)
- `modules/auth/auth.service.js` (`3`)
- `modules/brands/brand.service.js` (`2`)
- `modules/cart/cart.service.js` (`1`)
- `modules/categories/category.service.js` (`3`)
- `modules/inventory/inventory.service.js` (`7`)
- `modules/media/media.service.js` (`4`)
- `modules/notifications/notification.worker.js` (`5`)
- `modules/orders/counter.model.js` (`1`)
- `modules/orders/order.service.js` (`6`)
- `modules/payments/payment.service.js` (`8`)
- `modules/payments/refund.service.js` (`5`)
- `modules/payments/webhook.service.js` (`8`)
- `modules/products/product.service.js` (`9`)
- `modules/settings/settings.service.js` (`2`)
- `modules/users/user.service.js` (`1`)

Zero skipped, zero remaining in `server/src/`, and zero Mongoose deprecation warnings emitted during the full test suite.

---

## 5. Verification Results

- **Backend (`server/npm test` — Phase 6B.3.5.1):** **`23/23` files passed, `265/265` tests passed, `0` skipped, `0` failed** (`150.02s`, `exit 0`).
  - `MONGOOSE_WARN_any: 0`, `ERR_ERL_any: 0`, `REMAINING_new_true_in_src: 0`.
  - Focused `tests/orderSchedulerReliability.test.js`: **`5/5`** (rerun cleanly in **`6.66s`** after adding an explicit wall-clock wait past `initialLease.expiresAt` in the graceful-shutdown drain test; zero source files changed after the full `23/23` run).
    - Covers `ORDER-001` admin/staff/customer/guest/unauth/missing-field DTO visibility.
    - Covers `SCHED-001` concurrent acquisition, dual-scheduler cycle exclusion, renewal, stale-owner fencing on renew/release, crash expiry recovery, heartbeat renewal during long-running task, mid-cycle lease-loss abort, fail-closed acquisition error, local overlap guard, and graceful-shutdown drain lease preservation (≥2 deterministic renewals after `stop()`, wall-clock survival past initial `120ms` `leaseMs`, competing replica skipped with `lease_held`, subsequent task & manual `triggerRun()` skipped, fenced release only after completion, then competing replica takeover).
  - Other key suites inside the `23/23` run:
    - `tests/payments.test.js`: **`27/27`**, `tests/webhooks.test.js`: **`22/22`**, `tests/refunds.test.js`: **`12/12`**, `tests/media.test.js`: **`23/23`**, `tests/notifications.test.js`: **`9/9`**, `tests/orders.test.js`: **`10/10`**, `tests/db.test.js`: **`4/4`** (17-model registry + `scheduler_leases` index verified), `tests/env.test.js`: **`54/54`**.
- **Admin (`apps/admin`):** **`10/10` files passed, `47/47` tests passed** (`10.16s`), production `vite build` succeeded (`6.79s`, `1650` modules transformed).
  - `src/test/orders.test.jsx`: **`7/7`** (includes Admin-only provider/refund/orphan metadata display + Staff hiding + secret omission).
- **Storefront:** Not modified and not rerun in this phase.
- **Dependencies & lockfiles:**
  - `server` and `apps/admin` `npm ls --depth=0`: clean (`exit 0`).
  - `server` and `apps/admin` `npm audit --omit=dev` & `npm audit`: **`found 0 vulnerabilities`** (`exit 0`).
  - Zero manifest or lockfile modifications (all 6 `package.json`/`package-lock.json` timestamps remain `2026-12-31 02:16`).

### Explicit Verification Distinction (`SCHED-001`)
- **Replica-set concurrency tests (verified):** All lease acquisition races, cycle exclusion, renewal, stale-owner fencing, crash expiry takeover, heartbeat extension, mid-cycle lease loss, and fail-closed DB-error behaviors were executed against a real `mongodb-memory-server` WiredTiger replica set.
- **Unit/injected-timer checks (verified):** Long-running heartbeat renewal and mid-cycle lease-theft abort used short injected `leaseMs`/`renewIntervalMs` values against the real MongoDB collection.
- **Live Render infrastructure (NOT verified):** Multi-container deployment topology, network partitions between Render replicas and Atlas, and production log alerting have not been tested against live Render/Atlas infrastructure.

---

## 6. Known Limitations

1. **In-flight task cancellation on lease loss:** If a lease is lost mid-way through a single external provider call inside a task, the scheduler halts launching *subsequent* tasks immediately, while the already-started task finishes its current bounded call (record-level fencing prevents corruption).
2. **Admin refund initiation UI not included:** `OrderDetailPage.jsx` displays read-only provider/reconciliation/orphan metadata; initiating refunds remains an API-only Admin action.
3. **Admin Media Library/Picker & `maxActiveCustomerPickupOrders` UI:** Intentionally deferred as separate follow-up tasks.
