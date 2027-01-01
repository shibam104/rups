# Phase 6B.3.3 — Rate Limiting & Media Lifecycle Reliability

**Status:** Implemented — Pending Review (updated by Phase 6B.3.3.1 synchronous `deleteImage()` safety patch; do not begin Phase 6B.3.4 until approved)  
**Scope:** Findings `RATE-001`, `MEDIA-001`, and `MEDIA-002` only. Zero dependency/lockfile changes, zero Node engine changes, zero Razorpay/webhook/refund/order/inventory/auth-cookie changes, and zero storefront/admin frontend changes.

---

## 1. Findings Addressed & Existing Implementation Inspected

| Finding | Verified Pre-Fix State | Remediation |
|---|---|---|
| **`RATE-001`** | `server/src/middleware/rateLimit.js` used process-local `express-rate-limit` `MemoryStore` constructed lazily inside a request handler (triggering `ERR_ERL_CREATED_IN_REQUEST_HANDLER`). `register`, `login`, and `refresh` shared one `AUTH_RATE_LIMIT_MAX` bucket; `logout` and `change-password` had no auth-specific bucket. | Shared MongoDB-backed `MongoRateLimitStore` (`rate_limit_entries` collection, atomic aggregation-pipeline fixed-window upsert, TTL index, SHA-256 hashed keys, fail-closed `503`), eager limiter construction (zero `ERR_ERL_` warnings), separate per-endpoint/per-scope auth buckets, and `userId + IP` keying for `passwordChange`. |
| **`MEDIA-001`** | `media_assets` tracked only `status` (`AVAILABLE`/`DELETING`) and `deleteToken`. A crash between `AVAILABLE → DELETING` and `deleteOne()` left records stuck indefinitely, with no lease expiry, retry limit, error state, ambiguous-outcome guard, or scheduler recovery. | Added lease/retry/review fields and eligibility indexes to `media_assets`, implemented fenced `recoverStuckMediaDeletions()` + `flagExhaustedMediaDeletions()` with transactional reference rechecks and idempotent `'not found'` handling, and wired it into `createReconciliationScheduler()`. |
| **`MEDIA-002`** | `server/src/modules/media/media.routes.js` exposed only `POST /upload` and `DELETE /`. No admin listing endpoint existed. | Added Admin-only `GET /api/v1/admin/media` with strict Zod query validation (`purpose`, `status`, `needsManualReview`, `page`, `limit`), environment scoping, stable pagination envelope, safe projection omitting `deleteToken`/`_id`, and additive MongoDB indexes. |

---

## 2. Workstream 1 — `RATE-001`: Rate-Limit Storage Strategy & Trade-Offs

### Why MongoDB (instead of Redis)
- The approved stack provisions **Render + MongoDB Atlas + Vercel + Cloudinary + Razorpay**. No Redis service or client package is provisioned anywhere in the repository.
- Introducing Redis would add a new paid external dependency and operational surface area.
- For a single physical cosmetics store (~200 req / 15 min / IP baseline), a dedicated MongoDB `rate_limit_entries` collection provides shared state across replicas and process restarts with zero new packages.
- **Trade-off:** Adds 1 indexed MongoDB write per rate-limited API request (2 writes for routes covered by both global API and auth limiters). At single-store traffic levels this is well within Atlas replica-set headroom; if traffic later grows substantially, `MongoRateLimitStore` implements the standard `express-rate-limit` v7 `Store` interface and can be swapped for Redis without changing route wiring.

### Atomic Fixed-Window Algorithm & Privacy
- Model: `server/src/middleware/rateLimitEntry.model.js` (collection `rate_limit_entries`, 16th model in `ALL_MODELS`).
- Indexes: `{ key: 1 }` (`unique: true`) and `{ expiresAt: 1 }` (`expireAfterSeconds: 0` TTL cleanup).
- Keys are stored as `<prefix>:<sha256(clientKey).slice(0, 32)>` so raw client IPs are not stored unnecessarily in MongoDB.
- `increment()` executes a single-document MongoDB aggregation-pipeline `findOneAndUpdate` (`updatePipeline: true`, `upsert: true`, `returnDocument: 'after'`):
  - If `resetAt > now`: increments `hits` and keeps `resetAt`/`expiresAt`.
  - Otherwise (new key or expired window, even if MongoDB's ~60s TTL sweep has not yet deleted the document): resets `hits` to `1` and sets `resetAt`/`expiresAt` to `now + windowMs`.
  - Retries once on transient `E11000` duplicate-key race during simultaneous initial upserts.
- `localKeys = false` marks the store as distributed; distinct bucket `prefix` values avoid false `ERR_ERL_DOUBLE_COUNT` errors.

### Fail-Closed Store Failure Behavior
- `passOnStoreError: false` is set explicitly on every limiter.
- When `mongoose.connection.readyState !== 1` or MongoDB throws (after the single `11000` retry), `MongoRateLimitStore` logs a sanitized error and throws `AppError('RATE_LIMIT_STORE_UNAVAILABLE', ..., 503)`.
- Store outages **never** silently disable rate limiting or fall back to process-local memory.
- `/health`, `/ready`, and HMAC-authenticated `/api/v1/webhooks` remain mounted outside `apiRateLimiter()`.

### Separate Auth Buckets & Proxy Handling
- Scoped per router (`storefront`, `admin`, `legacy`) and per endpoint (`login`, `register`, `refresh`, `logout`, `passwordChange`):
  - `AUTH_LOGIN_RATE_LIMIT_MAX`: optional int `1..1000` (defaults to `AUTH_RATE_LIMIT_MAX`, default `15`).
  - `AUTH_REGISTER_RATE_LIMIT_MAX`: int `1..1000` (default `10`).
  - `AUTH_REFRESH_RATE_LIMIT_MAX`: int `1..1000` (default `30`).
  - `AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX`: int `1..1000` (default `5`; runs after `authenticate` and keys on `user:<id>|ip:<ip>`).
  - `AUTH_LOGOUT_RATE_LIMIT_MAX`: int `1..1000` (default `30`).
- Uses Express `req.ip` governed solely by the validated `TRUST_PROXY` hop count (`false`, `1`, `2`, `3`; never wildcard `true`), normalizing IPv4-mapped IPv6 (`::ffff:`). Spoofed `X-Forwarded-For` entries cannot bypass limits when `TRUST_PROXY=false` or `TRUST_PROXY=1`.
- Constructed eagerly during `createApp()` / `createAuthRouter()` (zero `ERR_ERL_CREATED_IN_REQUEST_HANDLER` warnings). `skip` returns `true` only when `NODE_ENV=test` and `forceEnable` is not set.

---

## 3. Workstream 2 — `MEDIA-001`: Stuck `DELETING` Recovery Lifecycle

### Existing Guarantees Preserved & Phase 6B.3.3.1 Synchronous Correction
- `deleteImage()` retains `AVAILABLE → DELETING`, unique `deleteToken` fencing, sequential transactional reference checks (`Product`, `ProductVariant`, `Category`, `Brand`, including inactive/archived), and external Cloudinary deletion outside MongoDB transactions.
- **Phase 6B.3.3.1 correction:** Previously, synchronous `deleteImage()` restored `AVAILABLE` whenever Cloudinary threw an error or returned an unexpected payload. Both `deleteImage()` and `processClaimedStuckDeletion()` now reuse the single `classifyCloudinaryDeleteError()` + `buildUnexpectedProviderResponseClassification()` + `persistFencedDeleteFailure()` helpers so **neither path ever restores `AVAILABLE` after an ambiguous error, definite rejection, or unexpected provider payload**:
  - `deleteImage()` claims `AVAILABLE → DELETING` with `deleteAttemptCount: 1`, `deleteClaimedAt`, and `deleteLeaseExpiresAt = now + MEDIA_RECOVERY_STALE_MS`.
  - Confirmed `result: 'ok'` → fenced `deleteOne({ _id, publicId, status: 'DELETING', deleteToken })` (`200 { deleted: true, publicId }`; `409 MEDIA_DELETE_CONFLICT` if lease lost).
  - Confirmed `result: 'not found'` → fenced `deleteOne(...)` removes stale registry record (`404 MEDIA_NOT_FOUND`; `409 MEDIA_DELETE_CONFLICT` if lease lost).
  - Ambiguous error (`ETIMEDOUT`, `ECONNRESET`, `408`/`429`/`5xx`, missing status) or unexpected provider payload → stays `DELETING`, sets `deleteLastOutcomeAmbiguous: true`, clears `deleteToken`/`deleteLeaseExpiresAt`, schedules bounded backoff via `deleteNextRetryAt` (or flags `deleteNeedsManualReview: true` when `attemptCount >= maxAttempts`), returns `503 MEDIA_DELETE_AMBIGUOUS` (or `409 MEDIA_DELETE_CONFLICT` with warning log if lease lost).
  - Definite non-retryable rejection (`400`/`401`/`403`/`422`) → stays `DELETING`, sets `deleteNeedsManualReview: true`, `deleteLastOutcomeAmbiguous: false`, `deleteNextRetryAt: null`, clears `deleteToken`/`deleteLeaseExpiresAt`, returns `502 MEDIA_DELETE_FAILED` (or `409 MEDIA_DELETE_CONFLICT` if lease lost).
  - A retry scheduled by synchronous `deleteImage()` is immediately eligible for `recoverStuckMediaDeletions()` once `deleteNextRetryAt <= now`.

### New `media_assets` Recovery Fields
- `deleteClaimedAt: Date | null`
- `deleteLeaseExpiresAt: Date | null`
- `deleteAttemptCount: Number` (non-negative int, default `0`)
- `deleteNextRetryAt: Date | null`
- `deleteLastErrorCode: String | null` (max 80 chars)
- `deleteLastErrorMessage: String | null` (max 300 chars)
- `deleteLastOutcomeAmbiguous: Boolean` (default `false`)
- `deleteNeedsManualReview: Boolean` (default `false`)

### Recovery State Transitions & Crash/Ambiguity Handling
1. **Exhaustion sweep (`flagExhaustedMediaDeletions`)**: Atomically flags eligible stale `DELETING` records whose `deleteAttemptCount >= maxAttempts` (including records that crashed during their final attempt) with `deleteNeedsManualReview: true`, `deleteLastErrorCode: 'MAX_ATTEMPTS_EXHAUSTED'`, clearing lease fields while preserving `deleteLastOutcomeAmbiguous`. Unexpired active leases (`deleteLeaseExpiresAt > now`) are never touched.
2. **Atomic fenced claim (`claimNextStuckMediaDeletion`)**: Claims one eligible record where `status === 'DELETING'`, `deleteNeedsManualReview !== true`, `$ifNull(deleteAttemptCount, 0) < maxAttempts`, `deleteNextRetryAt` is due/null, and either `deleteLeaseExpiresAt <= now`, released retry `deleteNextRetryAt <= now`, or legacy unleased `updatedAt <= now - staleAfterMs`. Assigns fresh `deleteToken`, updates `deleteClaimedAt`/`deleteLeaseExpiresAt`, and increments `deleteAttemptCount`.
3. **Transactional reference recheck (`processClaimedStuckDeletion`)**: Locks `{ _id, status: 'DELETING', deleteToken }` inside a MongoDB transaction and sequentially checks `Product`, `ProductVariant`, `Category`, and `Brand`:
   - Lock lost → returns `LEASE_LOST` (no Cloudinary call).
   - Referenced + `deleteLastOutcomeAmbiguous === false` → safely restores `AVAILABLE`, clears lease/error fields, returns `RESTORED_IN_USE` (no Cloudinary call).
   - Referenced + `deleteLastOutcomeAmbiguous === true` → remote file may already be gone; keeps `DELETING`, clears lease, sets `deleteNeedsManualReview: true` with `REFERENCED_WITH_AMBIGUOUS_DELETE` (never silently restores `AVAILABLE` or deletes).
4. **External Cloudinary deletion (outside DB transaction)**:
   - `result: 'ok'` or `result: 'not found'` (idempotent post-crash handling) → fenced `MediaAsset.deleteOne({ _id, status: 'DELETING', deleteToken })`.
   - If `deleteOne()` fails after Cloudinary returned `'ok'`, the record stays `DELETING` with its lease intact; after lease expiry, the next cycle retries, receives `'not found'`, and removes the DB record idempotently.
   - Ambiguous error (`ETIMEDOUT`, `ECONNABORTED`, `ESOCKETTIMEDOUT`, `ECONNRESET`, `EPIPE`, `ENOTFOUND`, `EAI_AGAIN`, HTTP `408`/`429`/`5xx`, missing status, or unexpected response payload) → keeps `DELETING`, sets `deleteLastOutcomeAmbiguous: true`, clears `deleteToken`/`deleteLeaseExpiresAt`, schedules bounded jittered exponential backoff via `deleteNextRetryAt` (30s base, 30m cap), or flags `deleteNeedsManualReview: true` when `deleteAttemptCount >= maxAttempts`. **Never restores `AVAILABLE`.**
   - Definite non-retryable `4xx` (`400`/`401`/`403`/`422`) → keeps `DELETING`, clears lease, sets `deleteNeedsManualReview: true` with `deleteLastOutcomeAmbiguous: false` and `deleteNextRetryAt: null`.
   - Every write/delete checks `{ _id, status: 'DELETING', deleteToken }`, so stale workers are strictly fenced out (`LEASE_LOST`).

### Scheduler Integration & New Environment Variables
- Registered `recoverStuckMediaDeletions({ batchSize })` in `createReconciliationScheduler()` (`server/src/jobs/scheduler.js`) alongside existing tasks.
- Preserves single-process `activeRun` overlap guard, sequential execution, graceful shutdown, and single-designated-scheduler deployment assumption (`RECONCILIATION_ENABLED`).
- New validated environment variables:
  - `MEDIA_RECOVERY_STALE_MS`: integer `30000..86400000` (default `300000` = 5 min).
  - `MEDIA_RECOVERY_MAX_ATTEMPTS`: integer `1..10` (default `5`).

---

## 4. Workstream 3 — `MEDIA-002`: Admin Media Listing API

- **Endpoint:** `GET /api/v1/admin/media` (Admin-only via existing `adminMediaRoutes.use(authenticate, requireAdmin)`; `staff` and `customer` get `403`, unauthenticated gets `401`).
- **Strict query validation (`listMediaSchema`, unknown params rejected with `422`):**
  - `purpose`: optional `'products' | 'categories' | 'brands'`
  - `status`: optional `'AVAILABLE' | 'DELETING'`
  - `needsManualReview`: optional `'true' | 'false'`
  - `page`: positive integer `>= 1` (default `1`)
  - `limit`: integer `1..100` (default `20`)
- **Environment isolation:** Always filters `{ environment: env.cloudinaryEnvPrefix }`.
- **Ordering & envelope:** `.sort({ createdAt: -1, _id: -1 })`, standard `sendSuccess(res, items, 200, { pagination })` with `{ page, limit, total, totalPages, hasNext, hasPrev }`.
- **Safe serialization (no `deleteToken`, no `_id`, no secrets, no credentials):** `id`, `publicId`, `url`, `purpose`, `environment`, `format`, `width`, `height`, `bytes`, `status`, `deleteNeedsManualReview`, `deleteAttemptCount`, `deleteLastOutcomeAmbiguous`, `deleteLastErrorCode`, `deleteClaimedAt`, `deleteLeaseExpiresAt`, `deleteNextRetryAt`, `createdAt`, `updatedAt`.

---

## 5. Index Registry Changes (`server/src/config/indexes.js`)

All new indexes are additive and created via non-destructive `createIndexes()` (total registered models: `15` → **`16`**):

- **`rate_limit_entries` (`RateLimitEntry` — new 16th model):**
  - `{ key: 1 }` (`unique: true`)
  - `{ expiresAt: 1 }` (`expireAfterSeconds: 0`)
- **`media_assets` (`MediaAsset` — existing model, additive indexes):**
  - `{ environment: 1, createdAt: -1, _id: -1 }`
  - `{ environment: 1, status: 1, createdAt: -1, _id: -1 }`
  - `{ environment: 1, purpose: 1, status: 1, createdAt: -1, _id: -1 }`
  - `{ status: 1, deleteNeedsManualReview: 1, deleteLeaseExpiresAt: 1, deleteNextRetryAt: 1 }`

Verified in `server/tests/db.test.js` (`ALL_MODELS.length === 16`, `ensureDatabaseIndexes()` builds all 16 models with `autoIndex: false`, and all new indexes are present).

---

## 6. Verification Results

### Phase 6B.3.3.1 Final Verification
- **Full backend test suite (`server/npm test`):** **`21/21` files passed, `250/250` tests passed, `0` skipped, `0` failed** (`147.72s`, `exit 0`).
- **`ERR_ERL_` warnings:** **`0`**.
- **Focused media suite (`tests/media.test.js`):** **`23/23` passed** (`4594ms`) — 7 existing (including updated ambiguous-failure assertion), 6 `MEDIA-001` recovery/concurrency/reference-recheck/DB-finalize-failure/backoff/fencing/exhaustion/scheduler-overlap, 3 `MEDIA-002` listing/RBAC/filtering/validation, and **7 Phase 6B.3.3.1 synchronous `deleteImage()` tests** (timeout → retry → recovery, `ECONNRESET` & HTTP `502` stay `DELETING`, HTTP `403` manual review, unexpected response ambiguous, `ok` & `not found` removal, and lease-loss fencing against a newer recovery worker).
- Other key suites executed in the same run: `tests/rateLimit.test.js` (`7/7`), `tests/authIsolation.test.js` (`8/8`), `tests/db.test.js` (`4/4`), `tests/env.test.js` (`52/52`).
- **Dependency checks (unchanged manifests/lockfiles):**
  - `npm ls --depth=0`: clean (all 18 direct deps satisfied).
  - `npm audit --omit=dev`: `found 0 vulnerabilities`.
  - `npm audit`: `found 0 vulnerabilities`.

---

## 7. Known Limitations & Deferred Work

1. **Admin UI unchanged:** Connecting the admin Media Library and Catalog Media Picker to `GET /api/v1/admin/media` is deferred until after review/approval of this backend phase.
2. **MongoDB write overhead for rate limits:** Appropriate for single-store traffic; high-traffic scaling can swap `MongoRateLimitStore` for Redis behind the same `express-rate-limit` `Store` contract.
3. **Single-designated-scheduler assumption:** `recoverStuckMediaDeletions` relies on `RECONCILIATION_ENABLED=true` on one designated replica (though individual records are also safe across concurrent workers via atomic `deleteToken` leasing).
4. **Manual review clearance flow:** Assets flagged `deleteNeedsManualReview: true` (after retry exhaustion, definite `4xx`, or ambiguous-with-reference) require operator investigation in Cloudinary and MongoDB before manual resolution; no admin force-reset endpoint exists yet.
5. **Pre-existing out-of-scope items:** Mongoose 9 `{ new: true }` deprecation warning (`returnDocument: 'after'`) and other Phase 6 audit findings (`ORDER-001`, `SEC-002`, `SCHED-001`, `LOG-001`, `USER-001`, `DOC-001`) remain deferred.
