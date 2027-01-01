# Staging Deployment Runbook — Cosmetics Store E-Commerce & Pickup Platform

> **Phase 6C.1 Deliverable** — Ordered staging deployment and validation guide using placeholders only.  
> **Important:** No external infrastructure (DNS, MongoDB Atlas, Cloudinary, Render, Vercel, Razorpay, Resend) has been provisioned or verified by this document. Replace `<CUSTOM_DOMAIN>` and credential placeholders strictly inside the hosting dashboards — never commit real secrets to Git or ZIP archives.  
> **Razorpay rule:** Use **test-mode** credentials (`rzp_test_*`) only on staging. Never use live Razorpay credentials on staging.

---

## Target Architecture & Naming

| Surface | Hosting | Target Staging URL | Root Directory |
| --- | --- | --- | --- |
| Customer Storefront | Vercel | `https://shop-staging.<CUSTOM_DOMAIN>` (or `https://shop.<CUSTOM_DOMAIN>` if dedicated staging domain) | `apps/storefront` |
| Admin Dashboard | Vercel | `https://admin-staging.<CUSTOM_DOMAIN>` | `apps/admin` |
| Backend API (+ Scheduler) | Render (Web Service) | `https://api-staging.<CUSTOM_DOMAIN>` | `server` |
| Database | MongoDB Atlas (Replica Set) | `mongodb+srv://...` (staging database) | External |
| Media | Cloudinary | Managed folder prefix `staging/` (`cloudinaryEnvPrefix`) | External |
| Payments | Razorpay **Test Mode** | `https://api-staging.<CUSTOM_DOMAIN>/api/v1/webhooks/razorpay` | External |
| Email | Resend | Verified sender domain (optional on staging; mandatory in prod) | External |

> **Critical same-site requirement:** `shop-staging`, `admin-staging`, and `api-staging` **must share the same registrable domain** (`<CUSTOM_DOMAIN>`) so host-only `HttpOnly; Secure; SameSite=Lax` refresh cookies (`sf_refresh_token` and `adm_refresh_token`) remain same-site in browsers. Default `*.vercel.app` + `*.onrender.com` cross-site domains will block refresh cookies under `SameSite=Lax`.

---

## Step 0 — Git Repository Prerequisite *(Verified Missing Locally)*

Render and Vercel deploy directly from a connected Git repository. Ensure `d:\rup` is initialized and pushed to a **private** remote (GitHub, GitLab, or Bitbucket) before Steps 4–5:

- Confirm `.gitignore` excludes `node_modules/`, `.env` (keep `.env.example`), `dist/`, `*.log`, and `*.zip`.
- Run `git status` before every push to guarantee no secrets or local ZIP archives are staged.
- Use a dedicated `staging` branch (or tag) so staging deploys remain isolated from production.

---

## Step 1 — Domain and DNS Preparation

1. Choose a registrable custom domain `<CUSTOM_DOMAIN>` controlled by the store owner (optionally a separate staging domain or `-staging` subdomains under the same registrable domain).
2. Plan DNS records (obtain exact target values from Vercel and Render after creating the projects/services in Steps 4–5):
   - `shop-staging.<CUSTOM_DOMAIN>` → CNAME / Vercel DNS target.
   - `admin-staging.<CUSTOM_DOMAIN>` → CNAME / Vercel DNS target.
   - `api-staging.<CUSTOM_DOMAIN>` → CNAME / Render custom-domain target.
3. Verify domain ownership in **Vercel** (Storefront project & Admin project) and **Render** (API service).
4. Confirm valid TLS/HTTPS certificates are issued and active on all three hostnames before browser auth testing.
5. Verify cookies remain **same-site** and **host-only** (never set a broad `Domain=.example.com` cookie attribute; `server/src/modules/auth/auth.controller.js` deliberately omits `Domain`).
6. Update CSP `connect-src` placeholder `https://api.example.com` to `https://api-staging.<CUSTOM_DOMAIN>` (staging branch/config) or `https://api.<CUSTOM_DOMAIN>` (production) in:
   - `apps/storefront/vercel.json`
   - `apps/admin/vercel.json`
   *(Do **not** commit guessed domains; only update once real domains are chosen.)*

---

## Step 2 — MongoDB Atlas

1. **Cluster provisioning:** Provision a dedicated **staging** MongoDB Atlas cluster (never share a production database/cluster). Choose a region geographically close to the Render service.
2. **Replica set verification:** Confirm the cluster is a replica set (`mongodb+srv://...`, multi-node or Atlas M0/Flex/M10+ replica set supporting multi-document transactions and logical sessions). On startup, `connectDB()` runs `{ hello: 1 }` and fails fast if standalone or sessions are unavailable.
3. **Database & least-privilege user:** Create a dedicated staging database name (e.g., `cosmetics_store_staging`) and a dedicated database user scoped strictly to `readWrite` (plus index-creation privileges on that DB — Atlas built-in `readWrite` includes `createIndex`) on `cosmetics_store_staging` only. Do **not** use the Atlas admin/root account at runtime.
4. **Network access / IP allowlisting:** Configure Atlas Network Access with Render's static outbound IP addresses (recommended) or temporary scoped staging access. Avoid permanent `0.0.0.0/0` in production.
5. **TLS:** Keep Atlas TLS enforced (default on `mongodb+srv://`; never pass `tlsInsecure=true`).
6. **Connection string:** Set `MONGODB_URI` in Render (e.g., `mongodb+srv://<USER>:<PASSWORD>@<CLUSTER>.mongodb.net/cosmetics_store_staging?retryWrites=true&w=majority`). URL-encode special characters in the password.
7. **Index initialization:**
   - The backend exposes a non-destructive CLI command: `npm run db:ensure-indexes` (`server/src/scripts/ensureIndexes.js`, sequential `createIndexes()` across all **17** registered models — never `syncIndexes()`).
   - Run `npm run db:ensure-indexes` once against the fresh staging database before traffic (and note `server.js` also calls `ensureDatabaseIndexes()` before `server.listen()`).
   - *Parity note:* In `server/src/config/db.js:50`, `autoIndex` is `true` whenever `NODE_ENV !== 'production'`, so staging runs Mongoose `autoIndex` during `connectDB()` **plus** explicit `ensureDatabaseIndexes()`. In production, `autoIndex` is `false` and `/ready` returns `503` until `ensureDatabaseIndexes()` completes.
8. **Connection pool considerations:** Mongoose uses the MongoDB driver's default pool (`maxPoolSize: 100` per process). On shared/low-tier Atlas clusters (M0/M2/M5/M10), verify `maxPoolSize × API_replicas` stays safely under your tier's connection limit.
9. **Backup configuration (required before production; practice on staging):**
   - Enable Atlas continuous/scheduled snapshots on a backup-capable tier (note: M0 free tier lacks automated cloud backups).
   - **Restore verification procedure:** Restore a snapshot into an isolated scratch cluster/database, run `verifyTransactionSupport()` / `npm run db:ensure-indexes`, verify document counts across `orders`, `payments`, `inventory_transactions`, `product_variants`, and `media_assets`, and confirm the API boots cleanly against the restored copy. *(Backup/restore has **not** been executed or verified in Phase 6C.1.)*

---

## Step 3 — Cloudinary

1. Use a **dedicated staging Cloudinary account/cloud** (or strictly isolated staging credentials) whenever possible so staging deletions and tests cannot affect production assets.
2. Confirm folder isolation: when `NODE_ENV=staging`, `env.cloudinaryEnvPrefix` evaluates to **`staging`**, so all server-uploaded assets live under `staging/products/<uuid>`, `staging/categories/<uuid>`, and `staging/brands/<uuid>`. Cross-environment `publicId`s are rejected by `isManagedPublicId()`.
3. Configure these three secret environment variables on Render:
   - `CLOUDINARY_CLOUD_NAME`
   - `CLOUDINARY_API_KEY`
   - `CLOUDINARY_API_SECRET`
4. Ensure Cloudinary delivery uses HTTPS (`res.cloudinary.com`, already allowed by `img-src` in both `vercel.json` files).
5. **Upload & deletion smoke tests (after Steps 4–5):**
   - Upload a valid JPEG/PNG/WebP (≤5 MB) via Admin Media Library → verify it appears in Cloudinary under `staging/<purpose>/` and returns HTTPS `res.cloudinary.com` URL.
   - Attempt to upload an SVG → verify rejection (`415`/`400`).
   - Attach image to a test category/product → attempt delete → verify `409 MEDIA_ASSET_IN_USE`.
   - Remove attachment → delete → verify removal from both Cloudinary and `media_assets`.

---

## Step 4 — Render (Backend API)

1. **Create Web Service:** Connect the repository in Render.
   - **Root Directory:** `server`
   - **Environment / Runtime:** Node (must match `package.json` `engines.node`: `^20.19.0 || ^22.13.0 || >=24.0.0`, recommended **Node 22 LTS** `>=22.13.0`)
   - **Build Command:** `npm ci` (or `npm ci --omit=dev` — zero dev dependencies are imported at runtime)
   - **Start Command:** `npm start` (`node src/server.js`)
2. **Environment variables:** Configure all required variables from the Phase 6C.1 inventory (never copy `.env` directly into Git):
   - `NODE_ENV=staging`
   - `LOG_LEVEL=info`
   - `TRUST_PROXY=1` *(critical on Render — Render terminates TLS behind a reverse proxy; leaving `TRUST_PROXY` unset defaults to `false` in staging and breaks per-client IP rate limiting and logs)*
   - `COOKIE_SECURE=true` *(auto-defaults to `true` when `NODE_ENV=staging` and origins use HTTPS; setting explicitly guarantees intent)*
   - `PORT` (Render injects `PORT`; `env.js` parses `PORT` automatically)
   - `MONGODB_URI`, `JWT_ACCESS_SECRET` (≥32 chars, random), `GUEST_TOKEN_SECRET` (≥32 chars, distinct random), `BCRYPT_ROUNDS=12`
   - `STOREFRONT_ORIGIN=https://shop-staging.<CUSTOM_DOMAIN>`
   - `ADMIN_ORIGIN=https://admin-staging.<CUSTOM_DOMAIN>`
   - `STOREFRONT_REFRESH_COOKIE_NAME=sf_refresh_token`
   - `ADMIN_REFRESH_COOKIE_NAME=adm_refresh_token`
   - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
   - `RAZORPAY_KEY_ID=rzp_test_...`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_TIMEOUT_MS=10000`
   - `RECONCILIATION_ENABLED=true`, `RECONCILIATION_INTERVAL_MS=60000`, `RECONCILIATION_BATCH_SIZE=20`, `RECONCILIATION_LEASE_MS=120000`
   - `EMAIL_ENABLED=false` initially (flip to `true` in Step 7 once Resend sender domain is verified)
3. **Custom domain:** Add `api-staging.<CUSTOM_DOMAIN>` and configure the DNS record from Step 1.
4. **Health check path:** Configure Render's health check to `/ready` (or `/health` for liveness + external uptime monitor on `/ready`).
   - `/health` → `200` once Express is listening (process liveness only).
   - `/ready` → `200` only when `mongoose.connection.readyState === 1` **and** `areIndexesReady() === true`; otherwise `503`.
5. **Initial admin seed (one-time):** Run `npm run seed:admin` from a Render Shell (or trusted terminal pointing at staging DB) with `ADMIN_SEED_NAME`, `ADMIN_SEED_EMAIL`, and a strong `ADMIN_SEED_PASSWORD` (12–128 chars). Production additionally mandates `ADMIN_SEED_CONFIRM=CREATE_INITIAL_ADMIN`.
6. **Scheduler behavior (multi-instance):**
   - When `RECONCILIATION_ENABLED=true`, **each** API instance starts `createReconciliationScheduler()`, coordinated globally by a fenced MongoDB distributed lease (`scheduler_leases`, `_id: 'reconciliation_scheduler'`, `RECONCILIATION_LEASE_MS=120000`, heartbeat every `floor(leaseMs / 3)` = `40s`).
   - Horizontal API scaling is safe without adding a separate worker process or Redis. Optionally, operators may set `RECONCILIATION_ENABLED=false` on API replicas and run one dedicated Render service with `RECONCILIATION_ENABLED=true`.
   - Note: Gracefully draining tasks keep renewing their lease until finished (Phase 6B.3.5.1); hard kill/crash recovers within `RECONCILIATION_LEASE_MS`.
7. **Log inspection:** Inspect Render structured JSON logs (Pino) to confirm:
   - `"MongoDB connected with transaction support verified"` (`topology: "replicaSet"`)
   - `"Database indexes ensured (non-destructive createIndexes)"` (`modelCount: 17`)
   - `"API server listening"`
   - `"Reconciliation scheduler started with MongoDB distributed lease"`
   - Zero leaked secrets, cookies, `Authorization`, or raw email/phone values.

---

## Step 5 — Vercel (Storefront & Admin — Two Independent Projects)

Deploy **two separate Vercel projects** from the same repository:

### Project A — Customer Storefront
- **Root Directory:** `apps/storefront`
- **Framework Preset:** Vite
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Install Command:** `npm ci`
- **Node.js Version:** `20.x` (≥`20.19.0`) or `22.x` (≥`22.13.0`, recommended) matching `engines.node`
- **Environment Variables (Production/Preview in Vercel):**
  - `VITE_API_BASE_URL=https://api-staging.<CUSTOM_DOMAIN>/api/v1` *(CRITICAL — without this, `src/lib/config.js` silently falls back to `http://localhost:5000/api/v1`!)*
  - `VITE_STORE_NAME=<Public Store Name>`
  - `VITE_STORE_PICKUP_LABEL=<Pickup Label>`
- **Custom Domain:** `shop-staging.<CUSTOM_DOMAIN>`
- **SPA & CSP check:** Confirm `apps/storefront/vercel.json` `connect-src` replaces `https://api.example.com` with `https://api-staging.<CUSTOM_DOMAIN>` while keeping Razorpay `script-src`/`connect-src`/`frame-src` allowances intact.

### Project B — Admin Dashboard
- **Root Directory:** `apps/admin`
- **Framework Preset:** Vite
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Install Command:** `npm ci`
- **Node.js Version:** `20.x` (≥`20.19.0`) or `22.x` (≥`22.13.0`, recommended) matching `engines.node`
- **Environment Variables:**
  - `VITE_API_BASE_URL=https://api-staging.<CUSTOM_DOMAIN>/api/v1` *(CRITICAL — silently falls back to `http://localhost:5000/api/v1` if omitted!)*
  - `VITE_STORE_NAME=<Public Store Name>`
- **Custom Domain:** `admin-staging.<CUSTOM_DOMAIN>`
- **SPA, noindex & CSP check:**
  - Confirm `apps/admin/vercel.json` `connect-src` replaces `https://api.example.com` with `https://api-staging.<CUSTOM_DOMAIN>`.
  - Verify `X-Robots-Tag: noindex, nofollow` and `<meta name="robots" content="noindex, nofollow" />`.
  - **Known CSP compatibility item to verify in browser DevTools:** `apps/admin/vercel.json` sets `style-src 'self' https://fonts.googleapis.com;` (without `'unsafe-inline'`), while 4 Admin UI elements use inline `style={{ ... }}` attributes (`CategoriesPage.jsx:329`, `ProductDetailPage.jsx:499`, `VariantFormDialog.jsx:294`, `PaymentBreakdownCard.jsx:89`). Inspect browser Console for CSP `style-src` violations during staging QA (especially Payment Breakdown bar widths and color swatches) before deciding whether to refactor those styles into CSS classes/utilities.

### Verify on both Vercel projects
- Direct browser navigation to nested SPA routes (e.g., `/products`, `/orders/lookup` on Storefront; `/orders`, `/media`, `/settings` on Admin) serves `200 index.html`.
- Static assets under `/assets/*` and `.js`/`.css`/`.svg`/`.webp` are **not** rewritten to `index.html`.
- Requests go strictly to `https://api-staging.<CUSTOM_DOMAIN>/api/v1/...` (zero `localhost:5000` calls).

---

## Step 6 — Razorpay Test Mode

1. Switch Razorpay Dashboard to **Test Mode** and generate API keys (`rzp_test_*`).
2. Store `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` on Render (never on Vercel).
3. Create a **Test Mode Webhook** in Razorpay Dashboard:
   - **URL:** `https://api-staging.<CUSTOM_DOMAIN>/api/v1/webhooks/razorpay`
   - **Secret:** Generate a strong random secret and set it identically as `RAZORPAY_WEBHOOK_SECRET` on Render.
   - **Active Events (verified against `server/src/modules/payments/webhook.service.js` lines 23–27):**
     - `payment.authorized`
     - `payment.captured`
     - `payment.failed`
     - `order.paid`
     - `refund.processed`
4. Verify webhook endpoint bypasses `express.json()` and `apiRateLimiter()` (raw-body HMAC verified via `X-Razorpay-Signature`).
5. Run a Razorpay test-card payment end-to-end → confirm webhook delivery log shows `200`, `webhook_events` records the event, `payments.status` becomes `CAPTURED`, `orders.orderStatus` becomes `CONFIRMED`, and `orders.reservationStatus` becomes `COMMITTED`.
6. Trigger an Admin API refund test (or test cancellation refund flow) → confirm `refund.processed` webhook transitions refund status to `REFUNDED` without auto-restocking inventory.

---

## Step 7 — Email (Resend)

1. Provision a **Resend** account and API key (`re_...`).
2. Verify the sending domain in Resend and add required DNS records (SPF, DKIM, and recommended DMARC) on `<CUSTOM_DOMAIN>`.
3. Set on Render:
   - `EMAIL_ENABLED=true`
   - `EMAIL_PROVIDER=resend`
   - `EMAIL_API_KEY=<resend_api_key>`
   - `EMAIL_FROM_ADDRESS=orders@<CUSTOM_DOMAIN>`
   - `EMAIL_FROM_NAME=<Store Name>`
   - `STORE_PUBLIC_NAME`, `STORE_PICKUP_ADDRESS`, `STORE_CONTACT_EMAIL`, `STORE_CONTACT_PHONE`
4. Place a test order (e.g., Pay-at-Store) → inspect `GET /api/v1/admin/notifications` and confirm delivery status transitions to `SENT` and the inbox receives the pickup-only email with no guest tokens/secrets exposed.

---

## Step 8 — End-to-End Staging Validation Checklist

*(Distinguish **Local** automated coverage already passed vs. **Live Staging** manual/E2E verification still required.)*

| # | Validation Scenario | Local Automated Status | Requires Live Staging Verification |
| --- | --- | --- | --- |
| 1 | Public storefront loads (HTTPS, CSP clean, no `localhost:5000`) | Unit/build tested | Yes (Vercel + custom domain + CSP console) |
| 2 | Product browsing, search, filters, pagination | Unit/integration tested | Yes |
| 3 | Variant selection (swatch, SKU, price, stock availability) | Unit/integration tested | Yes |
| 4 | Guest cart (localStorage + batch lookup) & registered cart + merge | Unit/integration tested | Yes |
| 5 | Customer registration, login, `sf_refresh_token` reload persistence, logout | Integration tested | Yes (browser `SameSite=Lax` + HTTPS) |
| 6 | Admin login, `adm_refresh_token` isolation (does not collide with storefront!) | Integration tested | Yes (same browser profile on both subdomains) |
| 7 | `staff` role restrictions (`media`, `settings`, `reports`, refunds, customer email hidden) | Integration tested | Yes |
| 8 | Checkout creates order with immutable snapshots & server-side tax/total | Integration tested | Yes |
| 9 | Atomic inventory reservation (`stockQuantity` unchanged, `reservedQuantity` incremented) | Replica-set tested | Yes (Atlas replica set) |
| 10 | Razorpay test payment completes via Checkout modal | Mocked SDK tested | Yes (real Razorpay Checkout iframe + CSP) |
| 11 | Razorpay webhook updates payment/order state (`X-Razorpay-Signature`) | Mocked webhook tested | Yes (real Razorpay delivery & retries) |
| 12 | Pay-at-store checkout reserves stock without Razorpay | Integration tested | Yes |
| 13 | Admin/staff collect eligible pickup orders (`CASH`/`UPI`/`CARD` & prepaid handover) | Integration tested | Yes |
| 14 | Order status transitions (`CONFIRMED → PACKING → READY_FOR_PICKUP → COLLECTED`) | Integration tested | Yes |
| 15 | Cancellation & refund paths (`VOID`, `REFUND_PENDING`, `REFUNDED`, orphan review) | Mocked refund tested | Yes (Razorpay test-mode refund + webhook) |
| 16 | Reservation expiry job releases unpaid stock | Replica-set tested | Yes (real timer tick on staging) |
| 17 | Media upload & Media Picker attachment (Category/Brand/Product/Variant) | Mocked Cloudinary + UI tested | Yes (real Cloudinary `staging/` folder) |
| 18 | Media deletion safeguards (`409` in-use, `DELETING`, recovery, manual review) | Mocked Cloudinary tested | Yes (real Cloudinary destroy) |
| 19 | Store settings persist & reload via `GET/PATCH /admin/settings` | Integration + UI tested | Yes |
| 20 | Customer & guest pickup limit (`maxActiveCustomerPickupOrders` / guest cap) enforced | Concurrency tested | Yes |
| 21 | Email notification delivered via Resend (no secrets/tokens leaked) | Mocked fetch tested | Yes (real Resend + SPF/DKIM inbox check) |
| 22 | Scheduler distributed lease prevents duplicate cycles across ≥2 API instances | Replica-set tested | Yes (scale Render staging briefly to 2 instances, inspect logs) |
| 23 | Legacy `/api/v1/auth/*` returns `404` on staging (`NODE_ENV=staging`) | Integration tested | Yes (curl staging endpoint) |
| 24 | `/health` (`200`) and `/ready` (`200` when connected+indexed; `503` when DB/index down) | Integration tested | Yes (Render probe check) |
| 25 | Unexpected `500` error returns generic message on staging (no raw `err.message`) | Unit tested (Phase 6C.1) | Yes |
| 26 | MongoDB Atlas backup & restore drill verified on scratch cluster | Not testable locally | Yes (mandatory before production launch) |

---

## Section 9 — Safe Post-Deploy Verification Commands (No Secrets)

Once `<SHOP_HOST>`, `<ADMIN_HOST>`, and `<API_HOST>` are live over HTTPS, run these non-destructive read/probe checks (never commit tokens or cookies from output):

```bash
# 1. Health (liveness) & Readiness (DB + indexes)
curl -i "https://<API_HOST>/health"
curl -i "https://<API_HOST>/ready"

# 2. Legacy shared-cookie /auth namespace MUST return 404 in staging/production
curl -i -X POST "https://<API_HOST>/api/v1/auth/login" \
  -H "Content-Type: application/json" -d '{}'

# 3. Disallowed CORS origin MUST return 403 CORS_ORIGIN_DENIED
curl -i "https://<API_HOST>/health" \
  -H "Origin: https://evil.example.invalid"

# 4. Missing CSRF Origin + X-Requested-With on refresh MUST return 403 CSRF_CHECK_FAILED
curl -i -X POST "https://<API_HOST>/api/v1/auth/storefront/refresh"

# 5. Invalid Razorpay webhook signature MUST be rejected (non-2xx)
curl -i -X POST "https://<API_HOST>/api/v1/webhooks/razorpay" \
  -H "Content-Type: application/json" \
  -H "X-Razorpay-Signature: invalid_sig" \
  -d '{"event":"payment.captured"}'

# 6. Verify Vercel frontend security headers & Admin noindex
curl -sI "https://<SHOP_HOST>/" | grep -iE "content-security-policy|strict-transport-security|x-frame-options|x-content-type-options|referrer-policy|permissions-policy"
curl -sI "https://<ADMIN_HOST>/" | grep -iE "content-security-policy|strict-transport-security|x-frame-options|x-content-type-options|referrer-policy|permissions-policy|x-robots-tag"

# 7. Verify nested SPA routes return 200 (not 404)
curl -s -o /dev/null -w "storefront /products -> %{http_code}\n" "https://<SHOP_HOST>/products"
curl -s -o /dev/null -w "admin /settings -> %{http_code}\n" "https://<ADMIN_HOST>/settings"
```

Verify in browser DevTools on both deployed frontends:
- Zero CSP violations (especially check Admin Payment Breakdown bar widths & swatch dots under `style-src`).
- Zero CORS errors and zero requests to `localhost:5000`.
- `sf_refresh_token` (`Path=/api/v1/auth/storefront`) and `adm_refresh_token` (`Path=/api/v1/auth/admin`) both show `HttpOnly`, `Secure`, `SameSite=Lax`, and no `Domain` attribute.
- Logging out on Storefront leaves Admin logged in, and vice versa.
