# Phase 6C.2 — Staging Infrastructure Provisioning & Deployment

**Status:** Blocked — Owner Provisioning Required / Pending Review (do not begin Phase 6C.3 or production rollout)  
**Environment Scope:** Staging only (no production deployment, no production data, no live Razorpay credentials).  
**Source Modifications:** **None** (`server/`, `apps/storefront/`, `apps/admin/`, `package.json`, and lockfiles are identical to the approved Phase 6C.1 baseline).

---

## 1. Execution Status Summary

This workspace currently has **no connected external provider accounts, no provider CLIs, no initialized Git remote repository, and no confirmed custom domain**. Under Phase 6C.2 execution rules, no external provisioning, DNS modification, live deployment, or CSP placeholder replacement was performed or simulated.

### Verified Environment & Tooling Check (Executed Locally)
- **Git repository in `d:\rup`:** `NO_GIT_REPO` (`.git` not present; required before connecting Render and Vercel).
- **Connected Antigravity plugin accounts:** None (`"No installed plugins declare account sign-ins."`).
- **Installed CLIs:** `vercel=False`, `render=False`, `mongosh=False`, `atlas=False`, `gh=False`.
- **Node / npm runtime:** Node `v22.15.0`, npm `11.18.0` (satisfies `^20.19.0 || ^22.13.0 || >=24.0.0` in all three `package.json` manifests).
- **Custom domain `<CUSTOM_DOMAIN>`:** Not yet confirmed by owner — CSP `https://api.example.com` placeholders in `apps/storefront/vercel.json` and `apps/admin/vercel.json` were intentionally **not** modified.

---

## 2. External Infrastructure Provider Status & Staging Inventory

*(Every provider status strictly reflects actual verified reality — zero fake deployments.)*

| Resource | Staging Target | Status | Owner / Blocker Details |
| --- | --- | --- | --- |
| **Git Repository (GitHub/GitLab)** | Private remote repo hosting `server/`, `apps/storefront/`, `apps/admin/` | **Owner action required** | `d:\rup` is not yet a Git repository; no remote origin configured for Render/Vercel CI builds. |
| **Custom Domain & DNS** | `shop.<CUSTOM_DOMAIN>`, `admin.<CUSTOM_DOMAIN>`, `api.<CUSTOM_DOMAIN>` (or `-staging` subdomains) | **Owner action required** | Domain not yet selected. DNS records and TLS verification are blocked until owner confirms `<CUSTOM_DOMAIN>`. |
| **MongoDB Atlas** | Dedicated staging replica-set cluster & `cosmetics_store_staging` DB | **Blocked due to missing access** | No Atlas account/CLI/credentials connected. Owner must provision replica set, least-privilege user, IP allowlist, TLS URI, and backup policy (note M0 lacks automated cloud backups). |
| **Cloudinary** | Dedicated staging cloud (recommended over folder-only isolation) | **Blocked due to missing access** | No Cloudinary admin credentials available here. Folder prefix evaluates to `staging/` when `NODE_ENV=staging`; dedicated staging cloud is recommended for full isolation. |
| **Render (Backend API)** | Separate staging Web Service (`server/`, Node 22 LTS, `/ready` health check, `TRUST_PROXY=1`) | **Blocked due to missing access** | Requires Git remote + Render account authorization + staging secrets configured via Render dashboard. |
| **Vercel (Storefront)** | Separate staging project (`apps/storefront`, `dist/`, `VITE_API_BASE_URL`) | **Blocked due to missing access** | Requires Git remote + Vercel authorization + real staging API URL + replacing `https://api.example.com` in `apps/storefront/vercel.json`. |
| **Vercel (Admin)** | Separate staging project (`apps/admin`, `dist/`, `VITE_API_BASE_URL`) | **Blocked due to missing access** | Requires Git remote + Vercel authorization + real staging API URL + replacing `https://api.example.com` in `apps/admin/vercel.json`. |
| **Razorpay (Test Mode)** | Test-mode API keys (`rzp_test_*`) + staging webhook `/api/v1/webhooks/razorpay` | **Blocked due to missing access** | No Razorpay dashboard access. Owner must configure test keys and 5 webhook events: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`. |
| **Email (Resend)** | Verified staging sender domain (SPF/DKIM/DMARC) + owner test mailbox | **Blocked due to missing access** | Optional initially (`EMAIL_ENABLED=false` allowed on staging); required to verify live email delivery and before production launch. |

> **Important Cloudinary isolation note:** Relying solely on `staging/` folder prefix inside a production Cloudinary cloud does **not** isolate API keys, billing, or rate limits. Provision a separate Cloudinary staging cloud (or dedicated sub-account/environment) where available.

---

## 3. Locally Verified Independent Checks (Phase 6C.2)

1. **Staging `loadEnv()` configuration matrix check (executed in Phase 6C.2):**
   Invoked `loadEnv()` in `server/src/config/env.js` with placeholder non-secret staging values (`NODE_ENV=staging`, `TRUST_PROXY=1`, HTTPS origins, `rzp_test_placeholder`, `EMAIL_ENABLED=false`, `RECONCILIATION_ENABLED=true`):
   - `isStaging`: **`true`**
   - `isProduction`: **`false`**
   - `trustProxy`: **`1`**
   - `cookieSecure`: **`true`** (auto-derived for HTTPS staging origins)
   - `suppressErrorDetails`: **`true`** (matches Phase 6C.1 `errorHandler.js` fix)
   - `cloudinaryEnvPrefix`: **`"staging"`**
   - `RAZORPAY_TIMEOUT_MS`: **`10000`**
   - `RECONCILIATION_ENABLED`: **`true`**
   - `allowedOrigins`: exact two HTTPS origins (zero wildcards)
2. **Frontend `dist/` bundle secret scan (executed in Phase 6C.2 against Phase 6C.1 local builds):**
   - `apps/storefront/dist` (`1` JS bundle): **`secret_name_hits = []`**, `localhost_5000_fallback_count = 1` *(expected because local build ran without `VITE_API_BASE_URL`; must be `0` in Vercel staging builds)*.
   - `apps/admin/dist` (`1` JS bundle): **`secret_name_hits = []`**, `localhost_5000_fallback_count = 1` *(same)*.
3. **Baseline test, build & audit results (unchanged from approved Phase 6C.1 — zero source files changed in 6C.2, suites not re-executed):**
   - Backend (`server/`): `23/23` files, `265/265` tests, `0` `[MONGOOSE]`/`ERR_ERL_` warnings, `npm ls --depth=0` clean, `0` audit vulnerabilities.
   - Storefront (`apps/storefront/`): `19/19` files, `63/63` tests, `vite build` green, `npm ls --depth=0` clean, `0` audit vulnerabilities.
   - Admin (`apps/admin/`): `11/11` files, `52/52` tests, `vite build` green, `npm ls --depth=0` clean, `0` audit vulnerabilities.

---

## 4. Environment Variable Configuration Checklist (No Secret Values)

Set exclusively in provider dashboards (never in Git, chat, or docs):

- **Render (Staging API):**
  - [ ] `NODE_ENV=staging`
  - [ ] `LOG_LEVEL=info`
  - [ ] `TRUST_PROXY=1` *(verify against real client IP in Render logs)*
  - [ ] `COOKIE_SECURE=true`
  - [ ] `MONGODB_URI` *(Atlas staging replica-set `mongodb+srv://`, least-privilege user, TLS)*
  - [ ] `JWT_ACCESS_SECRET` *(random ≥32 chars, unique to staging)*
  - [ ] `GUEST_TOKEN_SECRET` *(random ≥32 chars, distinct from `JWT_ACCESS_SECRET` and production)*
  - [ ] `BCRYPT_ROUNDS=12`
  - [ ] `STOREFRONT_ORIGIN=https://<SHOP_HOST>` *(exact origin, no trailing slash)*
  - [ ] `ADMIN_ORIGIN=https://<ADMIN_HOST>` *(exact origin, no trailing slash)*
  - [ ] `STOREFRONT_REFRESH_COOKIE_NAME=sf_refresh_token`
  - [ ] `ADMIN_REFRESH_COOKIE_NAME=adm_refresh_token`
  - [ ] `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` *(staging)*
  - [ ] `RAZORPAY_KEY_ID` (`rzp_test_*`), `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_TIMEOUT_MS=10000`
  - [ ] `RECONCILIATION_ENABLED=true`, `RECONCILIATION_INTERVAL_MS=60000`, `RECONCILIATION_BATCH_SIZE=20`, `RECONCILIATION_LEASE_MS=120000`
  - [ ] `EMAIL_ENABLED=false` initially → `true` once Resend domain is verified (`EMAIL_PROVIDER=resend`, `EMAIL_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`, `STORE_*`)
  - [ ] One-time seed CLI only: `ADMIN_SEED_NAME`, `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD` (12–128 chars) — do **not** leave `ADMIN_SEED_PASSWORD` permanently in runtime env vars.
- **Vercel (Storefront Staging):**
  - [ ] `VITE_API_BASE_URL=https://<API_HOST>/api/v1`
  - [ ] `VITE_STORE_NAME`, `VITE_STORE_PICKUP_LABEL`
  - [ ] Replace `https://api.example.com` in `apps/storefront/vercel.json` `connect-src` with `https://<API_HOST>`.
- **Vercel (Admin Staging):**
  - [ ] `VITE_API_BASE_URL=https://<API_HOST>/api/v1`
  - [ ] `VITE_STORE_NAME`
  - [ ] Replace `https://api.example.com` in `apps/admin/vercel.json` `connect-src` with `https://<API_HOST>`.

---

## 5. Verification Status — Live Staging Suites (Not Yet Executed)

| Area | Status | Notes |
| --- | --- | --- |
| DNS & TLS verification | **Not executed** | Blocked on `<CUSTOM_DOMAIN>` selection and provider setup. |
| Atlas replica set, `npm run db:ensure-indexes`, backup/restore drill | **Not executed** | Blocked on Atlas staging provisioning. |
| Cloudinary staging smoke tests (JPEG/PNG/WebP/SVG/oversized/attach/delete) | **Not executed** | Blocked on staging Cloudinary credentials + deployed API. |
| Render startup, `/health`, `/ready`, logs, multi-instance scheduler lease | **Not executed** | Blocked on Git remote + Render service. (Note: multi-instance safety requires testing with ≥2 Render instances!) |
| Vercel Storefront & Admin live deployment + browser CSP/CORS/cookie smoke tests | **Not executed** | Blocked on Git remote + Vercel projects + domain. (Verify Admin `style-src` vs 4 inline `style={{ ... }}` elements in browser DevTools.) |
| Razorpay Test Mode payment, webhook, duplicate, invalid-sig, expiry, refund | **Not executed** | Blocked on deployed HTTPS webhook URL + Razorpay test keys. |
| Resend staging email delivery & SPF/DKIM/DMARC | **Not executed** | Blocked on Resend account + sender domain + owner test mailbox. |
| Customer, Pay-at-Store, Admin, and Reliability E2E journeys | **Not executed** | Blocked on deployed staging stack. |

---

## 6. Exact Owner Actions Required to Unblock Live Phase 6C.2

1. **Initialize & push Git repository:** Create a private GitHub/GitLab repository, initialize Git in `d:\rup` (respecting `.gitignore`, which excludes `.env*`, `node_modules`, `dist`, and `*.zip`), and push the approved Phase 6C.1 baseline.
2. **Confirm custom domain `<CUSTOM_DOMAIN>`:** Choose the registrable domain and subdomain layout (`shop-staging.<CUSTOM_DOMAIN>`, `admin-staging.<CUSTOM_DOMAIN>`, `api-staging.<CUSTOM_DOMAIN>` — or dedicated staging domain) so `vercel.json` CSP placeholders can be replaced accurately.
3. **Provision external staging services (or authorize connected tools):**
   - MongoDB Atlas staging replica set (`cosmetics_store_staging` + least-privilege user + IP allowlist + backup tier confirmation).
   - Staging Cloudinary cloud/credentials.
   - Render staging Web Service (`server/`, Node 22 LTS, `/ready`, env vars above) — approve running `npm run db:ensure-indexes` and one-time `npm run seed:admin`.
   - Two Vercel staging projects (`apps/storefront` and `apps/admin`) with `VITE_API_BASE_URL`.
   - Razorpay **Test Mode** keys + webhook endpoint + 5 events.
   - Resend API key + verified sender domain + approved test mailbox address.
4. **Never paste secrets into chat or Git** — enter all credentials directly in Render, Vercel, Atlas, Cloudinary, Razorpay, and Resend dashboards.
5. Once live URLs are up, run the safe smoke-test commands added to [STAGING_DEPLOYMENT_RUNBOOK.md](file:///d:/rup/docs/STAGING_DEPLOYMENT_RUNBOOK.md) §9 and record the real outputs, request IDs, Razorpay test event IDs, and test asset IDs (never secrets) for ChatGPT review.

---

## 7. Known Limitations

- **Zero live infrastructure verified:** Do not treat local `loadEnv()` or local Vite builds as proof of working Atlas, Render, Vercel, Cloudinary, Razorpay, or Resend deployments.
- **No multi-instance Render test executed:** Distributed scheduler lease exclusion remains locally replica-set-verified only until tested with ≥2 live Render instances.
- **Admin CSP `style-src` check still pending in browser:** Four Admin elements (`CategoriesPage.jsx:329`, `ProductDetailPage.jsx:499`, `VariantFormDialog.jsx:294`, `PaymentBreakdownCard.jsx:89`) use inline `style={{ ... }}` attributes; inspect Console on staging before deciding on a refactor or policy adjustment.
- **Frontend `localhost:5000` fallback:** Confirm `localhost:5000` count is `0` in deployed Vercel build bundles once `VITE_API_BASE_URL` is set.
