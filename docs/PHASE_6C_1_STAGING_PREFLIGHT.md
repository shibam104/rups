# Phase 6C.1 — Staging Deployment Preparation & Infrastructure Preflight

**Status:** Implemented — Pending Review (do not begin Phase 6C.2 or production rollout until approved)  
**Scope:** Source-level deployment validation, security/cookie/CSP/readiness audit, complete environment variable inventory, staging deployment runbook ([STAGING_DEPLOYMENT_RUNBOOK.md](file:///d:/rup/docs/STAGING_DEPLOYMENT_RUNBOOK.md)), and one minimal security fix (`errorHandler.js` staging error-detail suppression). Zero dependency/lockfile changes, zero guessed domains, zero live external deployment claims.

---

## 1. Verified Source-Level Readiness

1. **Vercel frontends (`apps/storefront` & `apps/admin`):**
   - Independent Vite 6 + React 18 builds (`npm run build` → `dist/`), Node engine `^20.19.0 || ^22.13.0 || >=24.0.0`.
   - Both `vercel.json` files include SPA fallback rewrites excluding `/api`, `/assets`, and static file extensions (`.js`, `.mjs`, `.css`, `.map`, `.png`, `.jpe?g`, `.webp`, `.svg`, `.ico`, `.gif`, `.woff2?`, `.ttf`, `.eot`, `.json`, `.txt`, `.xml`, `.webmanifest`).
   - Both `vercel.json` files enforce `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
   - Admin additionally sets `X-Robots-Tag: noindex, nofollow` and `<meta name="robots" content="noindex, nofollow" />`.
   - Storefront CSP keeps `script-src 'self' https://checkout.razorpay.com`, `frame-src https://api.razorpay.com https://checkout.razorpay.com`, `connect-src 'self' https://api.example.com https://api.razorpay.com https://lumberjack.razorpay.com`, and `img-src 'self' https://res.cloudinary.com data:`.
   - Admin CSP keeps `script-src 'self'`, `frame-src 'none'`, `img-src 'self' https://res.cloudinary.com`, and `connect-src 'self' https://api.example.com`.
2. **Render backend (`server/`):**
   - ES modules (`"type": "module"`), `engines.node`: `^20.19.0 || ^22.13.0 || >=24.0.0`, start script `node src/server.js`.
   - Zero `devDependencies` (`mongodb-memory-server`, `supertest`, `vitest`) are imported anywhere under `server/src/`.
   - Strict startup sequence in `server/src/server.js`: `getEnv()` → `connectDB()` (verifies replica set / mongos `{ hello: 1 }` & logical sessions) → `ensureDatabaseIndexes()` (non-destructive sequential `createIndexes()` across all **17** models; zero `syncIndexes()` calls) → `ensureDefaultSettings()` → `server.listen()` → `createReconciliationScheduler().start()`.
   - Graceful shutdown (`SIGINT`, `SIGTERM`, `unhandledRejection`, `uncaughtException`) closes HTTP server, awaits `reconciliationScheduler.stop()` (with Phase 6B.3.5.1 lease heartbeat preservation while draining), then calls `disconnectDB()`, with a `10s` force-exit timer.
   - Distributed scheduler lease (`scheduler_leases`) coordinates multi-instance API scaling safely without Redis or a mandatory separate worker process. Operators may optionally set `RECONCILIATION_ENABLED=false` on API replicas to dedicate a single worker.
3. **Authentication, cookies, CORS, and CSRF:**
   - Distinct host-only (no `Domain` attribute) `HttpOnly; SameSite=Lax` refresh cookies: `sf_refresh_token` (`path: '/api/v1/auth/storefront'`) and `adm_refresh_token` (`path: '/api/v1/auth/admin'`).
   - `cookieSecure`: forced `true` in `production`; defaults to `true` in `staging` when either origin uses HTTPS (or explicit `COOKIE_SECURE=true`).
   - Legacy `/api/v1/auth/*` is mounted **only** when `NODE_ENV` is `development` or `test` (`404` in `staging`/`production`).
   - Protected `/me`, `PATCH /me`, `/change-password` enforce `requireCustomer` (storefront) and `requireStaffOrAdmin` (admin).
   - CORS uses exact `env.allowedOrigins` (`[STOREFRONT_ORIGIN, ADMIN_ORIGIN]`) with `credentials: true` — **no wildcard origin** exists anywhere in `server/src/`.
   - `assertCsrfSafeForCookieMutation()` enforces `Sec-Fetch-Site` ∈ `{same-origin, same-site}`, exact `Origin`, or `X-Requested-With: fetch` when `Origin` is absent.
4. **Health & readiness probes (`server/src/routes/health.routes.js`):**
   - Mounted outside `apiRateLimiter()`.
   - `GET /health`: liveness only — returns `200` `{ status: 'ok', uptimeSeconds, timestamp }`.
   - `GET /ready`: dependency readiness — returns `200` only when `mongoose.connection.readyState === 1` **and** `areIndexesReady() === true`; otherwise `503` `{ status: 'not_ready', database, indexes, timestamp }`. Exposes zero URIs, credentials, secrets, or stack traces.
5. **Minimal preflight security fix applied (`server/src/middleware/errorHandler.js`):**
   - Previously line 89 suppressed unexpected `500` error messages only when `process.env.NODE_ENV === 'production'`, even though `env.js` defines `suppressErrorDetails: isProduction || isStaging`.
   - Updated to suppress raw unexpected `500` `err.message` strings in **both** `staging` and `production`, returning `'An unexpected error occurred'`.
   - Added a `NODE_ENV=staging` regression assertion in `server/tests/middleware.test.js`.
6. **Env schema & `.env.example` parity:**
   - All **52** Zod `envSchema` keys exist in `server/.env.example` (`IN_SCHEMA_NOT_EXAMPLE = []`).
   - **4** CLI-only admin-seed keys exist in `server/.env.example` (`ADMIN_SEED_NAME`, `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD`, `ADMIN_SEED_CONFIRM`).
   - Every `env.<KEY>` reference under `server/src/` matches `envSchema` (`ENV_REFS_NOT_IN_SCHEMA = []`).
   - Direct `process.env.*` reads occur strictly for `NODE_ENV` and `LOG_LEVEL`.
7. **CSP placeholder locations requiring real domain replacement:**
   - `apps/storefront/vercel.json` line 15: `connect-src ... https://api.example.com ...`
   - `apps/admin/vercel.json` line 15: `connect-src ... https://api.example.com;`
   - Replace strictly with `https://api-staging.<CUSTOM_DOMAIN>` (staging) or `https://api.<CUSTOM_DOMAIN>` (production) after domains are chosen.

---

## 2. Complete Environment Variable Inventory

### A. Backend (`server/src/config/env.js` — 52 Schema Variables + 4 CLI Seed Variables)

| Name | Req / Opt | Dev Behavior | Staging Behavior | Prod Behavior | Consumer | Secret | Differs/Env |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `NODE_ENV` | Opt (`development`) | `development`; legacy `/auth` on | `staging`; legacy `/auth` off; `cloudinaryEnvPrefix=staging` | `production`; strict guards; `autoIndex=false`; legacy `/auth` off | `env.js`, `db.js`, `logger.js`, `errorHandler.js`, `routes/index.js`, `seedAdmin.js` | No | Yes |
| `PORT` | Opt (`5000`) | Local port `5000` | Render-injected | Render-injected | `server.js` | No | Yes |
| `LOG_LEVEL` | Opt (`info`) | `info` (`silent` in `test`) | `info` | `info` / `warn` | `logger.js` | No | Maybe |
| `TRUST_PROXY` | Req in prod; Opt elsewhere (`false`) | `false` | **Set `1` on Render** (defaults `false`!) | **Required** (`false`/`1`/`2`/`3`; never `true`) | `app.js`, rate limiter, logs | No | Yes |
| `MONGODB_URI` | Required | Local replica set URI | Atlas staging `mongodb+srv://` | Atlas prod `mongodb+srv://` (non-loopback) | `server.js`, `db.js`, `ensureIndexes.js`, `seedAdmin.js` | **Yes** | **Yes** |
| `JWT_ACCESS_SECRET` | Required (`>=32` chars) | Dev secret | Unique staging secret | Unique prod secret (distinct from `GUEST_TOKEN_SECRET`) | `auth.service.js`, `auth` mw | **Yes** | **Yes** |
| `GUEST_TOKEN_SECRET` | Required (`>=32` chars) | Dev secret | Unique staging secret | Unique prod secret (distinct from `JWT_ACCESS_SECRET`) | `order.service.js` | **Yes** | **Yes** |
| `JWT_ACCESS_EXPIRES_IN` | Opt (`15m`) | `15m` | `15m` | `15m` | `auth.service.js` | No | No |
| `REFRESH_TOKEN_TTL_DAYS` | Opt (`7`, `1..90`) | `7` | `7` | `7` | `auth.service.js` | No | No |
| `REFRESH_COOKIE_NAME` | Opt (`refresh_token`) | Legacy dev/test only | Unused (legacy disabled) | Unused (distinct check still runs) | `auth.controller.js` | No | No |
| `STOREFRONT_REFRESH_COOKIE_NAME` | Opt (`sf_refresh_token`) | `sf_refresh_token` | `sf_refresh_token` | `sf_refresh_token` (must be distinct) | `auth.controller.js` | No | No |
| `ADMIN_REFRESH_COOKIE_NAME` | Opt (`adm_refresh_token`) | `adm_refresh_token` | `adm_refresh_token` | `adm_refresh_token` (must be distinct) | `auth.controller.js` | No | No |
| `COOKIE_SECURE` | Opt (`true`/`false`) | `false` on HTTP | Auto `true` for HTTPS origins (set `true`) | Cannot be `false` (forced `true`) | `auth.controller.js` | No | Yes |
| `BCRYPT_ROUNDS` | Opt (`12`, `4..15`) | `12` (`4` in tests) | `12` | Must be `>=10` (rec `12`) | `auth.service.js`, `seedAdmin.js` | No | No |
| `STOREFRONT_ORIGIN` | Required URL | `http://localhost:5173` | `https://shop-staging.<DOMAIN>` | Exact HTTPS non-localhost, distinct | CORS, CSRF, cookies | No | **Yes** |
| `ADMIN_ORIGIN` | Required URL | `http://localhost:5174` | `https://admin-staging.<DOMAIN>` | Exact HTTPS non-localhost, distinct | CORS, CSRF, cookies | No | **Yes** |
| `ONLINE_RESERVATION_TTL_MINUTES` | Opt (`15`, `5..120`) | Seed default `15` | Seed default `15` | Seed default `15` | `settings.service.js` | No | No |
| `PICKUP_RESERVATION_TTL_HOURS` | Opt (`24`, `1..168`) | Seed default `24` | Seed default `24` | Seed default `24` | `settings.service.js` | No | No |
| `MAX_ACTIVE_GUEST_PICKUP_ORDERS` | Opt (`2`, `1..20`) | Seed default `2` | Seed default `2` | Seed default `2` | `settings.service.js` | No | No |
| `MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS` | Opt (`2`, `1..20`) | Seed default `2` | Seed default `2` | Seed default `2` | `settings.service.js` | No | No |
| `RATE_LIMIT_WINDOW_MS` | Opt (`900000`) | 15 min | 15 min | 15 min | `rateLimit.js` | No | No |
| `RATE_LIMIT_MAX` | Opt (`200`) | `200` | `200` | Tune to store traffic | `rateLimit.js` | No | Maybe |
| `AUTH_RATE_LIMIT_MAX` | Opt (`15`) | `15` | `15` | `15` | `rateLimit.js` | No | No |
| `AUTH_LOGIN_RATE_LIMIT_MAX` | Opt (falls back to `AUTH_RATE_LIMIT_MAX`) | `15` | `15` | `15` | `rateLimit.js` | No | No |
| `AUTH_REGISTER_RATE_LIMIT_MAX` | Opt (`10`) | `10` | `10` | `10` | `rateLimit.js` | No | No |
| `AUTH_REFRESH_RATE_LIMIT_MAX` | Opt (`30`) | `30` | `30` | `30` | `rateLimit.js` | No | No |
| `AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX` | Opt (`5`) | `5` | `5` | `5` | `rateLimit.js` | No | No |
| `AUTH_LOGOUT_RATE_LIMIT_MAX` | Opt (`30`) | `30` | `30` | `30` | `rateLimit.js` | No | No |
| `MEDIA_RECOVERY_STALE_MS` | Opt (`300000`) | 5 min | 5 min | 5 min | `media.service.js` | No | No |
| `MEDIA_RECOVERY_MAX_ATTEMPTS` | Opt (`5`) | `5` | `5` | `5` | `media.service.js` | No | No |
| `CLOUDINARY_CLOUD_NAME` | Required | Dev cloud | Staging cloud (recommended) | Prod cloud | `cloudinary.js`, `media.service.js` | No (identifier) | **Yes** |
| `CLOUDINARY_API_KEY` | Required | Dev key | Staging key | Prod key | `cloudinary.js` | **Yes** | **Yes** |
| `CLOUDINARY_API_SECRET` | Required | Dev secret | Staging secret | Prod secret | `cloudinary.js` | **Yes** | **Yes** |
| `RAZORPAY_KEY_ID` | Required | `rzp_test_*` | **`rzp_test_*` only** | **Must start with `rzp_live_`** | `razorpay.js`, `payment.service.js` | No (public key ID) | **Yes** |
| `RAZORPAY_KEY_SECRET` | Required | Test secret | Test secret | Live secret | `razorpay.js`, `payment.service.js` | **Yes** | **Yes** |
| `RAZORPAY_WEBHOOK_SECRET` | Required | Local secret | Staging webhook secret | Prod webhook secret | `webhook.service.js` | **Yes** | **Yes** |
| `RAZORPAY_TIMEOUT_MS` | Req in prod; Opt elsewhere (`10000`) | `10000` | `10000` (`1000..15000`) | **Required** (`1000..15000`) | `razorpay.js` | No | No |
| `RECONCILIATION_ENABLED` | Opt (`true`) | `true` | `true` | `true` (or `false` on non-worker APIs) | `server.js` | No | Maybe |
| `RECONCILIATION_INTERVAL_MS` | Opt (`60000`) | 60s | 60s | 60s (`10000..3600000`) | `server.js` | No | No |
| `RECONCILIATION_BATCH_SIZE` | Opt (`20`) | `20` | `20` | `20` (`1..100`) | `server.js` | No | No |
| `RECONCILIATION_LEASE_MS` | Opt (`120000`) | 120s | 120s | 120s (`15000..600000`) | `server.js`, `scheduler.js` | No | No |
| `EMAIL_ENABLED` | Opt (`false`); **Req `true` in prod** | `false` | `false` or `true` after domain verify | **Must be `true`** | `notification.worker.js` | No | **Yes** |
| `EMAIL_PROVIDER` | Opt (`resend`) | `resend` | `resend` | `resend` | `notification.service.js` | No | No |
| `EMAIL_API_KEY` | Req if `EMAIL_ENABLED=true` | Unused if disabled | Staging/Resend key | Real Resend key (not `re_replace_with_*`) | `resend.provider.js` | **Yes** | **Yes** |
| `EMAIL_FROM_ADDRESS` | Req valid email if `EMAIL_ENABLED=true` | Unused if disabled | Verified sender email | Verified sender email | `resend.provider.js` | No | **Yes** |
| `EMAIL_FROM_NAME` | Opt (`Cosmetics Store`) | Default | Store name | Store name | `resend.provider.js` | No | No |
| `STORE_PUBLIC_NAME` | Opt (`Cosmetics Store`) | Default | Store name | Store name | `notification.worker.js` | No | No |
| `STORE_PICKUP_ADDRESS` | Opt | Placeholder | Staging/real pickup text | Real shop address | `notification.worker.js` | No | Maybe |
| `STORE_CONTACT_EMAIL` | Opt | `""` | Staging/support email | Real support email | `notification.worker.js` | No | **Yes** |
| `STORE_CONTACT_PHONE` | Opt | `""` | Test/shop phone | Real shop phone | `notification.worker.js` | No | **Yes** |
| `EMAIL_MAX_ATTEMPTS` | Opt (`5`) | `5` | `5` | `5` | `notification.service.js` | No | No |
| `EMAIL_TIMEOUT_MS` | Opt (`10000`) | 10s | 10s | 10s | `resend.provider.js` | No | No |
| `ADMIN_SEED_NAME` *(CLI only)* | Opt (`Store Admin`) | One-time seed | One-time seed | One-time seed | `seedAdmin.js` | No | Maybe |
| `ADMIN_SEED_EMAIL` *(CLI only)* | Req for seed CLI | Seed email | Staging admin email | Prod admin email | `seedAdmin.js` | No (PII) | **Yes** |
| `ADMIN_SEED_PASSWORD` *(CLI only)* | Req for seed CLI (`12..128` chars) | Dev password | Strong unique password | Strong unique password | `seedAdmin.js` | **Yes** | **Yes** |
| `ADMIN_SEED_CONFIRM` *(CLI only)* | Req in prod only | Optional | Optional | Must be `CREATE_INITIAL_ADMIN` | `seedAdmin.js` | No | Yes |

### B. Frontend Build-Time Variables (`apps/storefront` & `apps/admin`)

| Name | App(s) | Req / Opt | Dev Default | Staging / Prod Requirement | Secret | Differs/Env |
| --- | --- | --- | --- | --- | --- | --- |
| `VITE_API_BASE_URL` | Storefront, Admin | Effectively **Required** in staging/prod | `http://localhost:5000/api/v1` | `https://api-staging.<CUSTOM_DOMAIN>/api/v1` (or `api.`) — **silent localhost fallback if omitted!** | No (public) | **Yes** |
| `VITE_STORE_NAME` | Storefront, Admin | Opt | `Atelier Cosmetics` | Actual public store name | No (public) | No |
| `VITE_STORE_PICKUP_LABEL` | Storefront | Opt | `In-store pickup only — no shipping or home delivery` | Shop pickup summary | No (public) | No |

---

## 3. Locally Tested Behavior (Phase 6C.1)

- **Backend (`d:\rup\server`):**
  - `npm test`: **`23/23` files passed, `265/265` tests passed, `0` failed, `0` skipped** (`165.71s`, exit `0`).
    - Includes `tests/db.test.js` (`4/4` — replica-set check, 17-model non-destructive `createIndexes()`, `autoIndex=false` `/ready` `503`→`200` gate), `tests/env.test.js` (`54/54` — production guards), `tests/middleware.test.js` (`7/7` — `/health`, `/ready`, CORS deny, `production` + `staging` error suppression), `tests/authIsolation.test.js` (`8/8`), `tests/orderSchedulerReliability.test.js` (`5/5`).
    - `[MONGOOSE]` warnings: **`0`**. `ERR_ERL_` warnings: **`0`**.
  - `npm ls --depth=0`: clean (exit `0`).
  - `npm audit --omit=dev` & `npm audit`: **`found 0 vulnerabilities`** (exit `0`).
- **Storefront (`d:\rup\apps\storefront`):**
  - `npm test`: **`19/19` files passed, `63/63` tests passed, `0` failed, `0` skipped** (`23.64s`, exit `0`).
  - `npm run build`: succeeded (`7.22s`, `1655` modules transformed; `dist/index.html` `0.98 kB`, `dist/assets/index-ROszd0V8.css` `28.05 kB`, `dist/assets/index-DbLUgF4B.js` `416.25 kB`).
  - `npm ls --depth=0`: clean (exit `0`).
  - `npm audit --omit=dev` & `npm audit`: **`found 0 vulnerabilities`** (exit `0`).
- **Admin (`d:\rup\apps\admin`):**
  - `npm test` (standalone rerun after an initial parallel 3-suite CPU-contention `findByRole` timeout in `mediaPicker.test.jsx`): **`11/11` files passed, `52/52` tests passed, `0` failed, `0` skipped** (`10.40s`, exit `0`).
  - `npm run build`: succeeded (`6.90s`, `1651` modules transformed; `dist/index.html` `0.88 kB`, `dist/assets/index-DzYyJK7P.css` `25.52 kB`, `dist/assets/index-pN9c6lxU.js` `533.10 kB`).
  - `npm ls --depth=0`: clean (exit `0`).
  - `npm audit --omit=dev` & `npm audit`: **`found 0 vulnerabilities`** (exit `0`).

> **Note:** Local builds and unit/integration tests verify source readiness only. They do **not** verify live Vercel hosting, Render runtime/networking, Atlas replica sets, DNS, TLS, real Razorpay checkout/webhooks, Cloudinary, or Resend delivery.

---

## 4. Owner Actions Still Required

1. Select and purchase/configure a custom registrable domain `<CUSTOM_DOMAIN>` for same-site subdomains (`shop-staging.`, `admin-staging.`, `api-staging.`).
2. Provision a MongoDB Atlas staging replica set, least-privilege database user, IP allowlist, and backup-capable tier (practice restore drill).
3. Provision a staging Cloudinary cloud (or dedicated staging keys) and confirm `staging/` folder separation.
4. Create the Render Web Service (`server/`, Node 22 LTS, `TRUST_PROXY=1`), configure secrets, custom domain, and `/ready` health check, then run `npm run db:ensure-indexes` and `npm run seed:admin`.
5. Create two independent Vercel projects (`apps/storefront` and `apps/admin`), set `VITE_API_BASE_URL` on each, attach custom domains, and replace `https://api.example.com` in both `vercel.json` CSP headers once the real API domain is known.
6. Configure Razorpay **test-mode** keys and webhook endpoint (`/api/v1/webhooks/razorpay`) with the 5 active events listed in the runbook.
7. Provision Resend API key, verify sender domain DNS (SPF/DKIM/DMARC), and enable `EMAIL_ENABLED=true`.
8. Execute the 26-item live staging checklist in [STAGING_DEPLOYMENT_RUNBOOK.md](file:///d:/rup/docs/STAGING_DEPLOYMENT_RUNBOOK.md) (including scaling Render staging briefly to 2 instances to observe distributed scheduler lease exclusion).

---

## 5. External Infrastructure Not Yet Verified

- DNS records, TLS certificates, and custom-domain routing on Vercel/Render.
- MongoDB Atlas replica-set connectivity, IP allowlist, index build on fresh cluster, backup snapshots, and restore drill.
- Render reverse-proxy hop count (`TRUST_PROXY=1` verification via real request IP logs).
- Real Cloudinary `staging/` upload/destroy round trip and HTTPS image rendering under CSP.
- Real Razorpay Checkout iframe/modal and webhook delivery/signature verification under Storefront CSP.
- Real Resend email delivery and inbox SPF/DKIM pass.
- Multi-instance Render scheduler lease behavior under real network latency.

---

## 6. Known Deployment Risks

1. **Admin CSP `style-src` vs. inline `style={{ ... }}` attributes (High visibility on staging):**
   - `apps/admin/vercel.json` sets `style-src 'self' https://fonts.googleapis.com;` (without `'unsafe-inline'`).
   - Four Admin UI elements currently use inline `style` attributes:
     - `apps/admin/src/pages/CategoriesPage.jsx:329` (`paddingLeft`)
     - `apps/admin/src/pages/ProductDetailPage.jsx:499` (`backgroundColor: swatchHex`)
     - `apps/admin/src/features/catalog/VariantFormDialog.jsx:294` (`backgroundColor: swatchHex.trim()`)
     - `apps/admin/src/features/reports/PaymentBreakdownCard.jsx:89` (`width: ${widthPct}%` — bar widths could render at `0` under strict CSP!)
   - CSP was **not** weakened in Phase 6C.1; verify in staging browser DevTools and plan a focused CSS/layout refactor (or deliberate CSP policy decision) before production launch.
2. **Silent `localhost:5000` fallback on frontend builds (Medium):**
   - Both `apps/storefront/src/lib/config.js` and `apps/admin/src/lib/config.js` fall back silently to `http://localhost:5000/api/v1` if `VITE_API_BASE_URL` is unset at Vercel build time. Double-check Vercel env vars on every project/environment and grep built bundles if unsure.
3. **Staging `autoIndex` parity gap (Low):**
   - `server/src/config/db.js:50` sets `autoIndex = process.env.NODE_ENV !== 'production'`, so staging runs Mongoose `autoIndex` during `connectDB()` in addition to explicit `ensureDatabaseIndexes()`. Only `production` exercises the `autoIndex: false` + `/ready` `503`→`200` gate end-to-end.
4. **Placeholder `https://api.example.com` in both `vercel.json` CSP headers (High — blocks API calls until replaced):**
   - Browser `fetch()` calls will be blocked by CSP until `https://api.example.com` is replaced with the actual staging/production API origin.
5. **Same-site domain requirement (`SameSite=Lax`):**
   - Deploying directly on default `*.vercel.app` + `*.onrender.com` without a shared custom registrable domain will break refresh-cookie persistence.
6. **`TRUST_PROXY` default in staging:**
   - Because `TRUST_PROXY` is mandatory only in `production`, omitting it on Render staging silently defaults to `false`, causing all users to share Render's proxy IP for rate limiting.
7. **Node.js default pool size on low-tier Atlas clusters:**
   - Mongoose defaults to `maxPoolSize: 100` per process; verify total connections across replicas fit your Atlas tier limit.
