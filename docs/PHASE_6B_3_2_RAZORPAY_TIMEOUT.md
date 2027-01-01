# Phase 6B.3.2 — Razorpay API Timeout & Payment-Initiation Lease Safety (`PAY-002`)

**Status:** Implemented — Pending Review (updated by [Phase 6B.3.2.1](file:///d:/rup/docs/PHASE_6B_3_2_1_RECONCILIATION_CONSISTENCY.md); do not begin Phase 6B.3.3 until approved)  
**Scope:** Finding `PAY-002` only. Phase 6B.3.2 left `refund.service.js`, `webhook.service.js`, and `reconcilePayments.job.js` untouched; Phase 6B.3.2.1 made the minimal atomic `$pull` correction in `reconcileAmbiguousInitiations()` (`reconcilePayments.job.js`) and conditional `razorpayOrderId: { $ne: lateOrderId }` guard in `onLateResolve` (`payment.service.js`). No dependency/lockfile changes, no frontend changes, and no unrelated audit findings modified.

---

## 1. Root Cause & Verified `razorpay@2.9.9` SDK Findings

Inspection of the installed `razorpay@2.9.9` package (`server/node_modules/razorpay/dist/`) established three concrete gaps:

1. **No SDK constructor or per-call timeout option:**
   - `new Razorpay(options)` (`dist/razorpay.js`) reads only `{ key_id, key_secret, oauthToken, headers }`. Passing a `timeout` option is silently ignored.
   - `api.get/post/put/patch/delete` (`dist/api.js`) accept no per-call Axios configuration (`timeout` or `AbortSignal`).
   - Internally, `razorpay@2.9.9` uses `axios@^1.18.1` and stores the Axios instance on `client.api.rq`.
2. **No bounded timeout vs. 30-second initiation lease:**
   - `INITIATION_LEASE_MS` in `server/src/modules/payments/payment.service.js` is `30_000` ms.
   - Without an explicit timeout, a stalled `razorpay.orders.create()` call could outlive the 30-second lease, increasing expired-lease reclamation, stale-worker contention, and orphan provider order risk.
3. **SDK `normalizeError` discards transport/timeout metadata:**
   - `dist/api.js` implements `normalizeError(err)` as `throw { statusCode: err.response.status, error: err.response.data.error }`.
   - When Axios aborts on timeout (`ECONNABORTED` / `ETIMEDOUT`) or connection reset (`ECONNRESET`), `err.response` is `undefined`, causing `TypeError: Cannot read properties of undefined (reading 'status')` and dropping `err.code`.
4. **Over-broad definite-rejection classification in `payment.service.js`:**
   - Previously, `isDefiniteProviderRejection(err)` treated every integer `4xx` status (`400..499`) as a definite rejection, including HTTP `408` (Request Timeout) and HTTP `429` (Too Many Requests), and did not check `error.http_status_code` or explicit timeout flags/codes.

---

## 2. Two-Layer Timeout Design (Zero `node_modules` Patching)

### Layer 1 — Transport Timeout (`server/src/config/razorpay.js`)
- `getRazorpayClient()` validates `RAZORPAY_TIMEOUT_MS` and assigns `instance.api.rq.defaults.timeout = timeoutMs`.
- Fails closed with a clear configuration error if `instance?.api?.rq?.defaults` is missing (preventing silent unbounded operation after future SDK upgrades).
- If `resetEnvCache()` changes `RAZORPAY_TIMEOUT_MS`, subsequent calls to `getRazorpayClient()` resync `client.api.rq.defaults.timeout` without replacing the cached instance.
- Because `refund.service.js` and `reconcilePayments.job.js` obtain their client from `getRazorpayClient()`, all real Razorpay HTTP requests across orders, refunds, and reconciliation automatically inherit this finite transport timeout without modifying those modules.

### Layer 2 — Operation Deadline & Late-Settlement Observation (`runWithRazorpayTimeout`)
- `payment.service.js` wraps `razorpay.orders.create()` with `runWithRazorpayTimeout()`.
- Uses a `setTimeout` timer (`unref()` enabled, always cleared in `finally`) racing against `Promise.resolve().then(() => invoke())`.
- When the deadline fires first:
  - Rejects promptly with `RazorpayTimeoutError` (`code: 'RAZORPAY_TIMEOUT'`, `isTimeout: true`, intentionally **no** `statusCode`).
  - Attaches settlement handlers to the underlying promise so late rejections never emit `UnhandledPromiseRejection`.
  - Runs `onLateResolve(lateOrder)` when a timed-out call resolves afterward, recording valid `lateOrder.id` values via an atomic conditional `$addToSet: { orphanProviderOrderIds: lateOrderId }` (`razorpayOrderId: { $ne: lateOrderId }`) on `Payment` and `$set: { needsManualReview: true }` on `Order` only when `matchedCount > 0` — **never** overwriting `razorpayOrderId`, `initiationStatus`, or any active lease token, and never re-adding an ID already attached as canonical. See [PHASE_6B_3_2_1_RECONCILIATION_CONSISTENCY.md](file:///d:/rup/docs/PHASE_6B_3_2_1_RECONCILIATION_CONSISTENCY.md) for the paired atomic `$pull` in `reconcileAmbiguousInitiations()`.
- Handles both real sockets and mocked `orders.create` spies deterministically.

---

## 3. Environment Configuration & Relationship to Initiation Lease

Updated `server/src/config/env.js` and `server/.env.example`:

- Exported constants:
  - `MIN_RAZORPAY_TIMEOUT_MS = 1_000`
  - `DEFAULT_RAZORPAY_TIMEOUT_MS = 10_000`
  - `MAX_RAZORPAY_TIMEOUT_MS = 15_000`
- `RAZORPAY_TIMEOUT_MS` validation:
  - Strict integer string/number preprocessing (rejects blank strings, floats, scientific notation, `0`, negatives, `< 1000`, `> 15000`, `NaN`, `Infinity`, and non-numeric strings such as `"unlimited"`).
  - **Explicitly required in `NODE_ENV=production`** (startup fails fast if omitted).
  - Defaults to `10_000` ms in `development`, `test`, and `staging`.
  - Returned frozen env object always exposes a finite integer in `[1000, 15000]`.
- Lease safety invariant:
  - `payment.service.js` asserts `MAX_RAZORPAY_TIMEOUT_MS < INITIATION_LEASE_MS` (`15_000 < 30_000`) at module load.
  - Default `10_000` ms leaves a **20-second safety margin**; maximum `15_000` ms leaves a **15-second safety margin** for DB commits, compensating cancellations, and event-loop jitter before the lease expires.

---

## 4. Definite vs. Ambiguous Failure Semantics

Hardened and exported `isDefiniteProviderRejection(err)` in `server/src/modules/payments/payment.service.js`:

| Outcome / Error | Classification | Result |
|---|---|---|
| `RazorpayTimeoutError` (`isTimeout: true`, `RAZORPAY_TIMEOUT`) | **Ambiguous** | `503 PAYMENT_INITIATION_AMBIGUOUS`, `UNKNOWN_PENDING_RECONCILIATION`, `needsManualReview: true`, reservation **preserved**, no blind retry |
| `ECONNABORTED`, `ETIMEDOUT`, `ECONNRESET` | **Ambiguous** | Same as above |
| SDK `normalizeError` `TypeError` (`err.response === undefined`) | **Ambiguous** | Same as above |
| HTTP `408` (Request Timeout) / `429` (Too Many Requests) | **Ambiguous** | Same as above (even if `error.http_status_code` is `408`) |
| HTTP `5xx` (`500`, `502`, `503`, etc.) | **Ambiguous** | Same as above |
| Other integer `4xx` (`400`, `401`, `422`, etc.) without timeout flag/code | **Definite rejection** | Compensating transaction: `Payment.status = FAILED`, `Order = CANCELLED/VOID/RELEASED`, `releaseVariants()` runs once, `502 PAYMENT_GATEWAY_ERROR` |

Stale-lease fencing and post-provider order-level write locking remain intact. When a request loses its lease or times out before resolving, a late provider order ID is preserved in `orphanProviderOrderIds` and `Order.needsManualReview` is set to `true` without overwriting a newer committed `razorpayOrderId` or `initiationStatus`.

---

## 5. Files Changed

- `server/src/config/env.js` — Exported timeout bounds, strict `RAZORPAY_TIMEOUT_MS` validation, required in `production`, `10_000` default in non-prod.
- `server/src/config/razorpay.js` — Added `RazorpayTimeoutError`, `getRazorpayTimeoutMs()`, fail-closed Axios `defaults.timeout` assignment/sync, and `runWithRazorpayTimeout()`.
- `server/src/modules/payments/payment.service.js` — Added `MAX_RAZORPAY_TIMEOUT_MS < INITIATION_LEASE_MS` invariant check, hardened/exported `isDefiniteProviderRejection()`, and wrapped `razorpay.orders.create()` with `runWithRazorpayTimeout()` plus additive late-response orphan capture.
- `server/.env.example` — Documented `RAZORPAY_TIMEOUT_MS=10000` and production requirement.
- `server/tests/setup.js` — Set explicit `RAZORPAY_TIMEOUT_MS = '10000'`.
- `server/tests/env.test.js` — Added `RAZORPAY_TIMEOUT_MS` to `BASE_PROD_ENV` and added 13 validation tests (min/max, dev default, missing in prod, blank, zero, negative, `< 1000`, `15001`, `30000`, float, `"unlimited"`, `"1e4"`, `Infinity`, `NaN`).
- `server/tests/authIsolation.test.js` — Added `RAZORPAY_TIMEOUT_MS = '10000'` to production app test env setup.
- `server/tests/payments.test.js` — Added 10 deterministic `PAY-002` tests (Axios timeout sync, classification matrix, `runWithRazorpayTimeout` late resolve/reject hooks, hanging `orders.create` timeout + reservation preservation + blocked retry + late orphan capture, late response with newer committed winner preserved, late rejection with zero unhandled rejections, HTTP `408`/`429`/SDK `TypeError` ambiguity, and definite `422` compensation).
- `docs/PHASE_6B_3_2_RAZORPAY_TIMEOUT.md` — This report.
- `docs/IMPLEMENTATION_ROADMAP.md` — Recorded Phase 6B.3.2 as implemented (pending review).

---

## 6. Verification Performed

### Phase 6B.3.2 initial verification
1. **Full backend test run (`server/npm test`):**
   - **19/20 files passed (`191 passed`)**; the 1 failure was a test-only duplicate `startTestDB()` call inside the new `PAY-002` `describe` block in `tests/payments.test.js` (file already had top-level `beforeAll`/`afterAll`).
2. **Targeted rerun (`npx vitest run tests/payments.test.js` after removing the duplicate nested hooks — zero `src/` changes):**
   - **1/1 file passed — `23/23` tests passed** (`11.53s`), including all 13 pre-existing initiation/lease/expiry/cancellation tests and all 10 new `PAY-002` tests.
   - Combined verified backend total: **20/20 files, 214/214 tests passed** (`191` + `23`).
3. **Config/client smoke check (`node -e` with `RAZORPAY_TIMEOUT_MS` omitted in `test` mode):**
   - Output: `timeoutCheck: { envTimeout: 10000, axiosTimeout: 10000 }`.

### Phase 6B.3.2.1 follow-up verification
- **Complete backend test run (`server/npm test`):** **`20/20` files passed, `218/218` tests passed** (`145.92s`, `exit 0`), including `tests/payments.test.js` (`27/27`), `tests/webhooks.test.js` (`22/22`), and `tests/env.test.js` (`43/43`). See [PHASE_6B_3_2_1_RECONCILIATION_CONSISTENCY.md](file:///d:/rup/docs/PHASE_6B_3_2_1_RECONCILIATION_CONSISTENCY.md).

**Frontends / Dependencies:** Not modified and not rerun (strict `PAY-002` backend scope).

---

## 7. Known Limitations & Residual Risks

1. **No per-request `AbortSignal` in `razorpay@2.9.9`:** A POST request timed out locally may already have been accepted by Razorpay server-side. Treating timeouts as `UNKNOWN_PENDING_RECONCILIATION` and capturing late responses into `orphanProviderOrderIds` mitigates this safely without blind retries.
2. **Transport-only timeout for `refund.service.js` and `reconcilePayments.job.js`:** Those callers inherit `client.api.rq.defaults.timeout` automatically, but were intentionally not refactored to use `runWithRazorpayTimeout()` to keep Phase 6B.3.2 strictly focused on `PAY-002` (payment initiation).
3. **Late-response capture is best-effort on process crash:** If the Node.js process terminates between local timeout rejection and the late HTTP response arriving, the in-memory `onLateResolve` callback cannot run; the existing `reconcileAmbiguousInitiations` job remains the durable fallback for `UNKNOWN_PENDING_RECONCILIATION` payments.
4. **Axios timeout granularity:** Axios `timeout` bounds response/inactivity timing, while `runWithRazorpayTimeout()` bounds total wall-clock wait in `orders.create`.
5. **Pre-existing out-of-scope warnings retained:** Mongoose 9 `{ new: true }` deprecation warning (`returnDocument: 'after'`) and `express-rate-limit` `RATE-001` warnings remain untouched for their own remediation phases.
