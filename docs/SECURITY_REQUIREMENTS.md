# Security Requirements & Auth Architecture

> **Phase 0 Deliverable** — Authentication, RBAC, payment integrity, API hardening, upload safety, and operational security requirements for production.

---

## 1. Authentication Architecture

### 1.1 Token Strategy: Short-Lived Access JWT + Rotating httpOnly Refresh Cookie
- **Access Token (JWT):**
  - Lifetime: **15 minutes**.
  - Signed with a strong random secret (`>= 256 bits`, `HS256`) or asymmetric key pair (`RS256`/`EdDSA`).
  - Sent via `Authorization: Bearer <token>` header.
  - Payload contains minimal non-sensitive claims only: `{ sub: userId, role, type: 'access' }`. Never put emails, phone numbers, or addresses inside JWTs.
  - Stored in **memory** on the React client (never `localStorage` to avoid XSS token theft).
- **Refresh Token (Opaque random 32+ bytes or signed token):**
  - Lifetime: **7–14 days**.
  - Stored in a cookie with `HttpOnly`, `Secure` (prod), `SameSite=Lax` (or `Strict` if same-site origin), scoped to `Path=/api/v1/auth`.
  - Stored **hashed (SHA-256)** in MongoDB `refresh_tokens` collection — never in plaintext.
  - **Rotation & Reuse Detection:** Every `/auth/refresh` revokes the old token, issues a new one in the same `familyId`. If a revoked token is presented again, **entire `familyId` is revoked** (assumes theft) and user must re-authenticate.

### 1.2 Password Security
- Hash passwords with **bcrypt** (cost factor `12`) or **Argon2id** (`argon2`).
- Minimum password policy: 8+ characters (do not impose annoying obsolete rules; allow passphrases).
- Always set `select: false` on `passwordHash` in Mongoose.
- Never return `passwordHash` or token hashes in any API response or log line.
- On password change, revoke all active refresh tokens for that user.

### 1.3 Initial Admin Bootstrapping
- **Never** expose a public `/auth/register-admin` endpoint.
- Seed the initial admin account via a one-time CLI script reading credentials from environment variables (`ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD`) and forcing password rotation on first login.

---

## 2. Role-Based Access Control (RBAC)

| Role / Tier | Permissions |
| --- | --- |
| `Authenticated` *(any role)* | Self-service account endpoints only (`/auth/me`, `/auth/logout`, `/auth/change-password`) |
| `customer` *(`Customer-only`)* | Browse public catalog, manage own cart (`/cart/*`), place customer orders, view/cancel own eligible unpaid orders (strictly scoped to `userId: req.user.id`) |
| `staff` *(`Staff+`)* | **Fulfillment only:** view orders, advance `CONFIRMED` → `PACKING` → `READY_FOR_PICKUP`, verify pickup, mark `COLLECTED`, record `PAY_AT_STORE` tender (`CASH`/`UPI`/`CARD`). **Explicitly denied (403):** altering prices/products/variants, manual inventory adjustments, issuing refunds, viewing sales reports, managing customers, editing store settings, or using customer cart/order routes |
| `admin` *(`Admin-only`)* | Full access to `/api/v1/admin/*` — catalog, variants, prices, inventory adjustments, order cancellations, refunds, media upload, reports, customer management, store settings |

### Authorization Enforcement Rules
1. **Default-deny:** Every non-public endpoint explicitly declares `authenticate` and `requireRole('admin')` or `requireRole('admin', 'staff')`.
2. **Object-level authorization (IDOR prevention):** Every customer-scoped route (`/orders/:orderId`, `/cart/*`) filters queries by `{ _id: orderId, userId: req.user.id }` — never look up solely by `:orderId`.
3. **Guest order anti-enumeration:** Guest orders **cannot** be fetched by guessing `orderId` or `orderNumber`. On checkout creation, the backend generates a 256-bit cryptographically random token (`crypto.randomBytes(32).toString('hex')`), stores **only its SHA-256 hash** in `orders.guestAccessTokenHash`, and returns the plaintext token once (+ emails a tracking link). `GET /api/v1/orders/guest` requires both `orderNumber` and the valid token, compared safely via hash match, and returns a uniform `404` on any mismatch.
4. **Never trust client role/ownership:** Ignore `role`, `isActive`, `userId`, `pricePaise`, `taxPaise`, `totalPaise`, `paymentStatus`, `orderStatus` if submitted on unauthorized request payloads (enforced by strict validation schemas that strip/reject unknown keys).
5. **Live account check on sensitive actions:** Refresh token endpoint and admin/staff middleware verify the user still exists and `isActive === true`.
6. **Automated RBAC regression tests:** Test suite explicitly asserts `403 Forbidden` for `staff` on `/admin/orders/:id/refund`, `/admin/variants/:id`, `/admin/products`, `/admin/inventory/adjust`, `/admin/reports/*`, and `/admin/settings`.

---

## 3. Financial & Payment Security

1. **Zero trust in frontend prices:** Server fetches authoritative **`product_variants.pricePaise`** inside the checkout transaction and computes `subtotalPaise`, `taxPaise`, and `totalPaise`.
2. **Zero trust in frontend payment claims:** Frontend `razorpay_signature` callback is treated strictly as a UX signal. Orders only transition to `PAID` after server-side HMAC verification **and** matching `amountPaise` + `currency` against the local order.
3. **Webhook Signature Verification:**
   - Capture raw request body buffer before JSON parsing strictly on `/api/v1/webhooks/razorpay`.
   - Compute HMAC-SHA256 using `RAZORPAY_WEBHOOK_SECRET`.
   - Compare signatures with `crypto.timingSafeEqual` (prevents timing side-channel attacks).
   - Reject missing/invalid signatures with `401 Unauthorized` before touching business logic.
4. **Secret Isolation:** `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` exist **only** on the backend. Only `RAZORPAY_KEY_ID` (public key) is returned to the storefront.
5. **No Raw Card/UPI Data:** All online card/UPI/netbanking details stay inside Razorpay's hosted Checkout modal (PCI-DSS scope stays minimal).

---

## 4. API & Input Hardening

- **HTTP Security Headers:** Use `helmet()` with safe defaults.
- **CORS:** Explicit allow-list of exact origins (`STOREFRONT_ORIGIN`, `ADMIN_ORIGIN`) with `credentials: true`. Never use `origin: '*'` with credentials.
- **Rate Limiting (`express-rate-limit` + shared MongoDB store):**
  - Backed by the `rate_limit_entries` collection (`MongoRateLimitStore`) using atomic fixed-window upserts, TTL cleanup, and SHA-256 hashed keys (shared across instances and restarts; fails closed with `503 RATE_LIMIT_STORE_UNAVAILABLE` if MongoDB is unreachable).
  - Global API baseline: `RATE_LIMIT_MAX` (default 200 req / 15 min / IP).
  - Separate auth buckets scoped per app (`storefront`/`admin`/`legacy`) and endpoint: `login` (`AUTH_LOGIN_RATE_LIMIT_MAX`, defaults to `AUTH_RATE_LIMIT_MAX` = 15), `register` (`AUTH_REGISTER_RATE_LIMIT_MAX`, default 10), `refresh` (`AUTH_REFRESH_RATE_LIMIT_MAX`, default 30), `logout` (`AUTH_LOGOUT_RATE_LIMIT_MAX`, default 30), and `passwordChange` (`AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX`, default 5, keyed by `userId + IP`).
  - Client IP extraction uses Express `req.ip` strictly honoring validated `TRUST_PROXY` (`false`, `1`, `2`, `3`; never wildcard `true`).
  - Order creation (`/orders`): e.g., 10 req / 15 min / user (prevents inventory-hoarding DoS via mass unpaid reservations). *(Planned follow-up.)*
  - Webhook route: **do not** aggressively rate-limit Razorpay's retry bursts; authenticate via HMAC instead.
- **Request Body Limits:** Global JSON limit `100kb` (prevents large-payload DoS).
- **Schema Validation:** Validate `body`, `params`, and `query` with Zod/Joi on **every** route; reject/strip unknown fields (mass-assignment protection).
- **NoSQL Injection Prevention:**
  - Never pass raw `req.body` or `req.query` directly into Mongoose filters.
  - Reject keys starting with `$` or containing `.` (`express-mongo-sanitize` or strict Zod schemas).
  - Validate every `:id` parameter with `mongoose.isValidObjectId`.
  - Allow-list sort fields and regex-escape user search strings (ReDoS prevention).
- **XSS Prevention:**
  - React escapes output by default; forbid `dangerouslySetInnerHTML`.
  - Store plain text product descriptions (or sanitize strictly if rich text is ever added).
  - Strict Content-Security-Policy (CSP) configured at hosting/proxy layer.
- **CSRF Protection (Defense-in-Depth):**
  - Access tokens are sent via `Authorization` header (immune to CSRF).
  - Refresh cookies remain host-only (`no Domain`), `HttpOnly`, `SameSite=Lax`, `Secure` (prod and HTTPS staging), with app-scoped names and paths.
  - Cookie mutation endpoints (`POST /auth/{storefront,admin,}/refresh` and `/logout`) enforce `assertCsrfSafeForCookieMutation()`:
    - If `Sec-Fetch-Site` is present, only `same-origin` or `same-site` is accepted (`403 CSRF_CHECK_FAILED` otherwise).
    - If `Origin` is present, it must exactly match the namespace allowlist (`STOREFRONT_ORIGIN` or `ADMIN_ORIGIN`; `403 CORS_ORIGIN_DENIED` otherwise).
    - If `Origin` is absent, requests are NOT exempted and must carry `X-Requested-With: fetch` (`403 CSRF_CHECK_FAILED` otherwise). Both frontend apps send `X-Requested-With: fetch` on refresh and logout; `'X-Requested-With'` is in CORS `allowedHeaders`.
- **Logging Redaction (Pino):** Structured logs redact passwords/confirmation fields, JWTs, refresh/access/guest tokens and hashes, Razorpay/Cloudinary/email secrets, `credentials`, `email`, `phone`, `req.headers["x-guest-token"]`, `req.headers["x-razorpay-signature"]`, `req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`, `req.body.guest.{email,phone,name}`, and `*.customerSnapshot.{email,phone}` across top-level, nested, and array paths while preserving diagnostic IDs.
- **Password & Customer Session Hygiene:** `changePassword()` rejects reuse of the current password (`400 PASSWORD_REUSE_NOT_ALLOWED`) via `bcrypt.compare` and atomically revokes all refresh tokens across all scopes. Admin customer deactivation (`PATCH /admin/customers/:id/status`) updates `isActive` and revokes all refresh tokens in a single MongoDB transaction; reactivation never restores revoked tokens.
- **Admin Seeding Guardrails:** `npm run seed:admin` enforces a 12–128 char password, never overwrites existing accounts or prints secrets/raw email, and requires `ADMIN_SEED_CONFIRM=CREATE_INITIAL_ADMIN` when `NODE_ENV=production`.
- **Order Field-Level Visibility & Distributed Scheduler Lease:** `GET /admin/orders/:orderId` restricts provider/reconciliation/orphan payment metadata to `admin` and omits `customerSnapshot.email` and provider metadata from `staff`, `customer`, and guest responses (lease tokens and refund idempotency keys are omitted even for `admin`). Scheduled jobs coordinate globally through the fenced MongoDB `scheduler_leases` collection (`RECONCILIATION_LEASE_MS`, heartbeat renewal, mid-cycle lease-loss abort, and fail-closed acquisition).
- **Error Handling:** Global error middleware maps internal errors to safe messages in production. Never leak stack traces, MongoDB connection strings, or file paths.

---

## 5. Media Upload Security (Cloudinary)

- Uploads are **Admin-only** (`authenticate` + `requireRole('admin')`).
- Validate **file size** (max **5 MB** per image) and **MIME type + binary magic bytes** (allow only `image/jpeg`, `image/png`, `image/webp`; declared MIME must match detected file signature; SVG rejected to prevent XSS).
- Do not trust original filename or extension.
- Use `multer.memoryStorage()` (never write untrusted files to local disk).
- Generate server-controlled Cloudinary folder paths (`<env>/products/`, `<env>/brands/`, `<env>/categories/` where `<env>` is `dev`, `staging`, or `prod`) and UUID public IDs. Client-supplied `folder`/`publicId` values are rejected.
- `DELETE /admin/media` strictly verifies `publicId` belongs to the current environment's managed folders and blocks deletion (`409`) if referenced by any product, variant, category, or brand (including inactive and archived records). No force-delete bypass exists.
- Keep `CLOUDINARY_API_SECRET` strictly on the backend.

---

## 6. Secrets Management & Environment Safety

- Never commit `.env` files or real credentials to Git. Provide `.env.example` with placeholders only.
- Validate **all required environment variables** at server startup using a strict schema (`env.js`). Fail fast with a clear error message if any required secret is missing or malformed.
- Minimum required secrets:
  - `NODE_ENV`, `PORT`
  - `MONGODB_URI`
  - `JWT_ACCESS_SECRET` (min 32 chars)
  - `STOREFRONT_ORIGIN`, `ADMIN_ORIGIN`
  - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
  - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
  - `ONLINE_RESERVATION_TTL_MINUTES` (default `15`)
  - `PICKUP_RESERVATION_TTL_HOURS` (default `24`)
  - Email provider credentials (`EMAIL_ENABLED`, `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`, `STORE_PUBLIC_NAME`, `STORE_PICKUP_ADDRESS`, `STORE_CONTACT_EMAIL`, `STORE_CONTACT_PHONE`, `EMAIL_MAX_ATTEMPTS`, `EMAIL_TIMEOUT_MS` — `EMAIL_API_KEY` and verified `EMAIL_FROM_ADDRESS` are strictly required at startup when `EMAIL_ENABLED=true`; never logged or returned in API responses)
- **Email Privacy & Injection Protection:** Templates escape all dynamic text (`escapeHtml`), emit plain-text alongside HTML, explicitly state pickup-only / no shipping, never include guest access tokens, token hashes, internal ObjectIds, or payment secrets, and never log email bodies. Admin visibility (`GET /api/v1/admin/notifications`) is strictly read-only, admin-only, and masks recipient addresses. No arbitrary email-sending endpoint exists.
- Rotate JWT secrets, Razorpay keys, and DB passwords if ever suspected exposed.

---

## 7. Logging, Auditing & Operational Security

- **Structured Logging Redaction:** Automatically redact `authorization`, `cookie`, `password`, `passwordHash`, `token`, `x-razorpay-signature`, and card/secret fields from logs.
- **Audit Trails:**
  - `inventory_transactions` logs who (`performedBy`) changed stock, when, by how much, and why.
  - `orders` logs `cancelledBy`, `completedBy`, and status timestamps.
  - `payments` logs `recordedBy` for offline cash/UPI/card collections.
  - `webhook_events` records every webhook received and its outcome.
- **Production Dependency Hygiene:** Run `npm audit` in CI, pin dependency versions with lockfiles, keep Node.js on an active LTS release.
- **Database Backups:** Enable automated daily backups + point-in-time recovery on MongoDB Atlas and periodically test restore procedures.
- **HTTPS Everywhere:** Enforce TLS 1.2+ and HSTS on storefront, admin dashboard, and API.
