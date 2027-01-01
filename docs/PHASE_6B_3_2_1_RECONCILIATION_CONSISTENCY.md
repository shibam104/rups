# Phase 6B.3.2.1 — Late Razorpay Order Reconciliation Consistency

**Status:** Implemented — Pending Review (Do not begin Phase 6B.3.3 until approved)  
**Scope:** Corrective update to the `PAY-002` late-response vs. ambiguous-initiation reconciliation interaction only. No changes to timeout values, Node engine declarations, dependencies/lockfiles, Razorpay SDK behavior, refund/webhook lifecycle logic, inventory logic, or storefront/admin code.

---

## 1. Finding Resolved

In Phase 6B.3.2, `onLateResolve` in `server/src/modules/payments/payment.service.js` unconditionally executed:

```js
Payment.updateOne({ _id: payment._id }, { $addToSet: { orphanProviderOrderIds: lateOrderId } })
```

Meanwhile, `reconcileAmbiguousInitiations()` in `server/src/jobs/reconcilePayments.job.js` attached a uniquely matched Razorpay order as `Payment.razorpayOrderId` without removing that exact ID from `Payment.orphanProviderOrderIds`.

As a result, the same provider order ID could exist simultaneously as both `razorpayOrderId` and an entry in `orphanProviderOrderIds`, causing `reconcileOrphanProviderOrders()` to inspect a canonical order and potentially record a legitimate captured payment as an orphan payment.

---

## 2. Atomic Invariant & Corrections

Both mutations target the same `Payment` document and rely exclusively on MongoDB single-document/transaction atomicity (no read-then-write check):

> **Invariant:** A provider order ID must never reside simultaneously in both `Payment.razorpayOrderId` and `Payment.orphanProviderOrderIds`.

### A. Canonical-ID-aware late-response capture (`server/src/modules/payments/payment.service.js`)
- Updated `onLateResolve` to filter conditionally:
  ```js
  const orphanRes = await Payment.updateOne(
    {
      _id: payment._id,
      razorpayOrderId: { $ne: lateOrderId },
    },
    { $addToSet: { orphanProviderOrderIds: lateOrderId } }
  );
  ```
- When `razorpayOrderId` is absent, MongoDB matches `{ razorpayOrderId: { $ne: lateOrderId } }` and records `lateOrderId` additively, then flags `Order.needsManualReview = true`.
- When `razorpayOrderId` is a different winning ID, MongoDB matches and records `lateOrderId` as an orphan while leaving `razorpayOrderId`, `initiationStatus`, and active leases untouched, then flags `Order.needsManualReview = true`.
- When `razorpayOrderId` already equals `lateOrderId`, `matchedCount === 0`: the ID is not re-added to `orphanProviderOrderIds` and `onLateResolve` returns without issuing an unnecessary manual-review update (any pre-existing `needsManualReview` flag remains preserved).

### B. Atomic orphan removal upon canonical attachment (`server/src/jobs/reconcilePayments.job.js`)
- Normalized `const [matchedOrderId] = uniqueMatches.keys()` (already `.trim()`med, matching `onLateResolve`'s `lateOrder.id.trim()`).
- Inside the existing `reconcileAmbiguousInitiations()` MongoDB transaction, updated the `Payment.findOneAndUpdate(...)` that attaches `razorpayOrderId` to simultaneously pull only the promoted ID:
  ```js
  {
    $set: {
      razorpayOrderId: matchedOrderId,
      status: 'PENDING',
      initiationStatus: 'CREATED',
      initiationLeaseToken: null,
      initiationLeaseExpiresAt: null,
      initiationLastError: null,
      reconciliationLastCheckedAt: checkNow,
    },
    $pull: { orphanProviderOrderIds: matchedOrderId },
  }
  ```
- Also reused `matchedOrderId` in the `!eligibleOrder` branch for consistency.
- Preserved all existing guards: `UNKNOWN_PENDING_RECONCILIATION`, `razorpayOrderId: { $exists: false }`, order eligibility checks, `needsManualReview` preservation, transaction boundaries, and unrelated orphan IDs.

### C. Concurrent Ordering Safety
1. **Late callback first → reconciliation second:** Late callback adds `order_X` to `orphanProviderOrderIds`; reconciliation's transaction atomically sets `razorpayOrderId = order_X` and executes `$pull: { orphanProviderOrderIds: order_X }`. Unrelated orphans remain untouched.
2. **Reconciliation first → late callback second:** Reconciliation sets `razorpayOrderId = order_X`; late callback's conditional `updateOne({ _id, razorpayOrderId: { $ne: order_X } }, ...)` matches `0` documents and does not re-add `order_X`.
3. **Simultaneous WiredTiger contention:** Both operations contend on the same `Payment` document write lock; whichever commits second either pulls `order_X` out (reconciliation retries on WriteConflict if needed) or skips re-adding `order_X` (`matchedCount === 0`).

---

## 3. Files Changed

- `server/src/modules/payments/payment.service.js` — Conditional `razorpayOrderId: { $ne: lateOrderId }` guard in `onLateResolve`, skipping `needsManualReview` write when `matchedCount === 0`.
- `server/src/jobs/reconcilePayments.job.js` — Added `$pull: { orphanProviderOrderIds: matchedOrderId }` inside the atomic `reconcileAmbiguousInitiations()` transaction update and used trimmed `matchedOrderId`.
- `server/tests/payments.test.js` — Added 4 real MongoDB replica-set regression tests under `Phase 6B.3.2.1 — Late Razorpay order reconciliation consistency`.
- `docs/PHASE_6B_3_2_1_RECONCILIATION_CONSISTENCY.md` — This report.
- `docs/PHASE_6B_3_2_RAZORPAY_TIMEOUT.md` — Cross-referenced the Phase 6B.3.2.1 correction.
- `docs/IMPLEMENTATION_ROADMAP.md` — Recorded Phase 6B.3.2.1 as implemented (Pending Review).

---

## 4. Verification

Executed `npm test` in `d:\rup\server` (complete single-run backend suite on `mongodb-memory-server` replica set, `vitest v4.1.12`):

- **Overall:** **`20/20` test files passed, `218/218` tests passed** (`145.92s`, `exit 0`).
- **Focused suites included in that run:**
  - `tests/payments.test.js`: **`27/27` passed** (`15032ms`) — all 13 pre-existing Phase 3B.1 tests, all 10 Phase 6B.3.2 `PAY-002` tests, and all 4 new Phase 6B.3.2.1 tests:
    1. Late response adds orphan when no canonical ID exists → reconciliation promotes it and `$pull`s it → unrelated `order_GENUINE_ORPHAN` remains → `reconcileOrphanProviderOrders()` calls `fetchPayments` only for `order_GENUINE_ORPHAN` (never the newly canonical ID) and records only the genuine orphan capture.
    2. When the only late ID is promoted to canonical, `orphanProviderOrderIds` becomes `[]` and `reconcileOrphanProviderOrders()` scans `0` records (`fetchPayments` never called).
    3. When reconciliation attaches canonical ID first, late callback's conditional `Payment.updateOne` returns `matchedCount === 0`, leaves `orphanProviderOrderIds` empty, and `reconcileOrphanProviderOrders()` scans `0` records.
    4. Concurrent `reconcileAmbiguousInitiations()` and late callback on the real WiredTiger replica set never leave the same ID in both `razorpayOrderId` and `orphanProviderOrderIds`.
  - `tests/webhooks.test.js`: **`22/22` passed** (`8410ms`) — including existing `reconcileAmbiguousInitiations` and `reconcileOrphanProviderOrders` tests.
  - `tests/env.test.js`: **`43/43` passed** (`65ms`) — including all `RAZORPAY_TIMEOUT_MS` validation checks.

No frontend files, dependencies, lockfiles, or timeout values were modified.

---

## 5. Known Residual Limitations

Unchanged from Phase 6B.3.2:
- `razorpay@2.9.9` exposes no per-call `AbortSignal`, so a locally timed-out POST may still complete server-side.
- `refund.service.js` and `reconcilePayments.job.js` inherit the transport-level Axios timeout only.
- In-memory `onLateResolve` cannot run after a process crash; `reconcileAmbiguousInitiations` remains the durable fallback.
