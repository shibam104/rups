# Phase 6B.2 — Authentication Isolation & Frontend Deployment Hardening Report

**Phase:** 6B.2 (Session Isolation, Cookie/Domain Strategy, Vercel Rewrites, CSP & Proxy Trust)  
**Date:** 2026-12-31  
**Status:** Complete — awaiting source ZIP review and approval (Phase 6B.3 **not** started)

---

## 1. Findings Addressed

| ID | Severity | Status | Summary |
|---|---|---|---|
| `AUTH-001` | HIGH | **COMPLETE** | Storefront and Admin now use isolated auth route namespaces, distinct host-only refresh cookies (`sf_refresh_token` vs. `adm_refresh_token`), distinct cookie paths, per-app role guards, per-app Origin checks, and `RefreshToken.appScope` isolation. |
| `AUTH-002` | HIGH | **COMPLETE (App Config / Strategy)** · *External DNS Pending* | Preserved `SameSite=Lax`, `Secure`, `HttpOnly`, host-only cookies (no `SameSite=None`, no wildcard CORS). Enforced distinct HTTPS non-localhost origins in production. Custom domain DNS, Vercel domains, and Render custom-domain wiring remain owner actions (§5, §10). |
| `DEPLOY-001` | HIGH | **COMPLETE** | Added `apps/storefront/vercel.json` and `apps/admin/vercel.json` with React Router SPA fallback rewrites that exclude `/api`, `/assets`, and static file extensions. |
| `FE-001` | LOW | **COMPLETE** *(Live Razorpay/CSP staging check pending)* | Added tailored CSP, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Strict-Transport-Security`, `Permissions-Policy` to both `vercel.json` files (plus `X-Robots-Tag: noindex, nofollow` on Admin). Zero `'unsafe-eval'`; zero `'unsafe-inline'` in `script-src`. |
| `DEPLOY-003` | LOW | **COMPLETE** | Replaced blind `trust proxy = 1` with explicit validated `TRUST_PROXY` (`false`, `1`, `2`, or `3` — required in production, never `'true'`). Separated `isStaging` from `isProduction`, defaulted `cookieSecure` to `true` for HTTPS staging (via `COOKIE_SECURE`), and gated internal Cloudinary error details via `suppressErrorDetails` (`production` or `staging`). |

---

## 2. Root Causes

- **`AUTH-001`:** Both frontends shared `/api/v1/auth/*`, a single `refresh_token` cookie, and `Path=/api/v1/auth`. Logging into both apps in one browser overwrote cookies, triggered cross-app token reuse revocation, and logged out both apps. Refresh tokens also lacked an `appScope` binding.
- **`AUTH-002`:** Default `*.vercel.app` and `*.onrender.com` hostnames are cross-site (Public Suffix List), so browsers drop `SameSite=Lax` refresh cookies on credentialed `fetch()` requests.
- **`DEPLOY-001`:** Neither `apps/storefront` nor `apps/admin` had a `vercel.json` SPA rewrite for `createBrowserRouter` deep links and reloads.
- **`FE-001`:** Neither Vercel SPA delivered security headers or CSP (Helmet only covers backend API JSON responses).
- **`DEPLOY-003`:** `app.js` hardcoded `env.isProduction ? 1 : false` for `trust proxy`, `auth.controller.js` checked only `env.isProduction` for `Secure` cookies, and `media.service.js` checked only `env.isProduction` before returning raw Cloudinary error messages — breaking IP/protocol handling and cookie/error hardening in HTTPS `staging`.

---

## 3. Architecture Decisions

1. **Dual App-Scoped Auth Namespaces + Legacy Compatibility:**
   - `/api/v1/auth/storefront/*` → `customer` only, `sf_refresh_token`, `Path=/api/v1/auth/storefront`.
   - `/api/v1/auth/admin/*` → `staff` / `admin` only (**no `/register` route**), `adm_refresh_token`, `Path=/api/v1/auth/admin`.
   - `/api/v1/auth/*` → retained legacy alias (`refresh_token`, `Path=/api/v1/auth`, `appScope: 'legacy'`) for existing backend tests/consumers; neither frontend calls it anymore.
2. **Database-Level `appScope` Binding:**
   - Added `appScope` (`'storefront' | 'admin' | 'legacy'`, default `'legacy'`) on `refresh_tokens` with compound index `{ userId: 1, appScope: 1, revokedAt: 1 }`.
   - Presenting a token from one scope to another returns `401 INVALID_REFRESH_TOKEN` on refresh and is a silent no-op on logout — never revoking the other app's token family.
   - `changePassword` intentionally revokes **all** active refresh tokens across every `familyId` and every `appScope` for that user atomically.
3. **Host-Only Cookies (No `Domain` Attribute):**
   - Omitting `Domain` keeps cookies scoped exclusively to `api.<CUSTOM_DOMAIN>`, preventing exposure to sibling subdomains (`shop.`, `admin.`, etc.) while traveling cleanly on same-site `credentials: 'include'` requests when all three hosts share one registrable domain.
4. **No `SameSite=None` Workaround:**
   - Production and HTTPS staging keep `SameSite=Lax` + `Secure` + `HttpOnly`. Switching to `SameSite=None` is rejected because it degrades security and is restricted by Safari ITP / Firefox ETP.
5. **Explicit `TRUST_PROXY` & Distinct `staging` Semantics:**
   - `TRUST_PROXY` accepts only `'false'`, `'1'`, `'2'`, or `'3'` (never wildcard `'true'`) and is mandatory in `NODE_ENV=production`.
   - `isStaging` remains distinct from `isProduction` (so staging keeps `rzp_test_*` and optional `EMAIL_ENABLED=false`), while `cookieSecure` defaults to `true` whenever `staging` uses `https://` origins and `suppressErrorDetails` is `true` in both `production` and `staging`.

---

## 4. Cookie Names, Paths & Lifecycle Matrix

| Application | Base Route | Cookie Name (Env Var) | Cookie `Path` | Flags | Allowed Login Roles | `/register` | Origin Check (when header present) |
|---|---|---|---|---|---|---|---|
| Storefront | `/api/v1/auth/storefront` | `sf_refresh_token` (`STOREFRONT_REFRESH_COOKIE_NAME`) | `/api/v1/auth/storefront` | `HttpOnly; SameSite=Lax; Secure` *(prod & HTTPS staging)*; **no `Domain`** | `customer` | Mounted | `STOREFRONT_ORIGIN` only |
| Admin | `/api/v1/auth/admin` | `adm_refresh_token` (`ADMIN_REFRESH_COOKIE_NAME`) | `/api/v1/auth/admin` | `HttpOnly; SameSite=Lax; Secure` *(prod & HTTPS staging)*; **no `Domain`** | `staff`, `admin` | **Not mounted (`404`)** | `ADMIN_ORIGIN` only |
| Legacy alias | `/api/v1/auth` | `refresh_token` (`REFRESH_COOKIE_NAME`) | `/api/v1/auth` | Same flags; **no `Domain`** | All active roles | Mounted | `STOREFRONT_ORIGIN` or `ADMIN_ORIGIN` |

- `env.js` enforces that all three cookie names match `/^[A-Za-z0-9_-]+$/` and are strictly distinct.
- `res.clearCookie()` passes the exact same `name`, `path`, `httpOnly`, `secure`, and `sameSite` attributes as `res.cookie()`.
- Both frontend API clients (`apps/storefront/src/services/apiClient.js`, `apps/admin/src/services/apiClient.js`) send `credentials: 'include'` on every request; access JWTs remain strictly in memory.

---

## 5. Required Production Domain Configuration (Owner Action — Not Live)

Intended placeholder topology (not yet provisioned or DNS-verified):

- **Storefront (Vercel):** `https://shop.<CUSTOM_DOMAIN>`
- **Admin (Vercel):** `https://admin.<CUSTOM_DOMAIN>`
- **API (Render):** `https://api.<CUSTOM_DOMAIN>`

Required settings before launch:
1. **DNS:** Add `CNAME` / `A` records pointing `shop`, `admin` to Vercel and `api` to Render (all under the **same** registrable domain).
2. **Vercel (Storefront project):** Root directory `apps/storefront`, custom domain `shop.<CUSTOM_DOMAIN>`, env `VITE_API_BASE_URL=https://api.<CUSTOM_DOMAIN>/api/v1`.
3. **Vercel (Admin project):** Root directory `apps/admin`, custom domain `admin.<CUSTOM_DOMAIN>`, env `VITE_API_BASE_URL=https://api.<CUSTOM_DOMAIN>/api/v1`.
4. **Render (Backend service):** Custom domain `api.<CUSTOM_DOMAIN>`, TLS enabled, `STOREFRONT_ORIGIN=https://shop.<CUSTOM_DOMAIN>`, `ADMIN_ORIGIN=https://admin.<CUSTOM_DOMAIN>`, `TRUST_PROXY=1` *(or `2` if Cloudflare/CDN sits in front of Render — verify exact hop count)*, `COOKIE_SECURE=true`.
5. **CSP placeholder replacement:** Replace `https://api.example.com` in **both** `apps/storefront/vercel.json` and `apps/admin/vercel.json` with `https://api.<CUSTOM_DOMAIN>` before deploying.

*Do not deploy production auth on default `*.vercel.app` ↔ `*.onrender.com` hostnames.*

---

## 6. Vercel Rewrites & Security Headers (`DEPLOY-001`, `FE-001`)

Both `apps/storefront/vercel.json` and `apps/admin/vercel.json` use:

```json
{
  "rewrites": [
    {
      "source": "/((?!api(?:/|$)|assets(?:/|$)|.*\\.(?:js|mjs|css|map|png|jpe?g|webp|svg|ico|gif|woff2?|ttf|eot|json|txt|xml|webmanifest)$).*)",
      "destination": "/index.html"
    }
  ]
}
```

- **Rewritten to `/index.html`:** `/products`, `/products/:slug`, `/cart`, `/checkout`, `/orders`, `/orders/:orderRef`, `/account`, `/account/orders`, `/inventory`, `/catalog`, `/settings`, `/categories`, `/brands`, `/media`, `/login`, `/register`.
- **Excluded (genuine `404` / proxy passthrough):** `/api`, `/api/*`, `/assets/*`, and files ending in static extensions (`.js`, `.mjs`, `.css`, `.map`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`, `.ico`, `.gif`, `.woff`, `.woff2`, `.ttf`, `.eot`, `.json`, `.txt`, `.xml`, `.webmanifest`).
- **Common headers:**
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `X-Frame-Options: DENY`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains` *(no `preload` until owner verifies HTTPS across every subdomain permanently)*
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- **Admin extra header:** `X-Robots-Tag: noindex, nofollow`.

---

## 7. Content Security Policy (CSP) & External Provider Allowances

Verified against both built `dist/index.html` files (zero inline `<script>` or `<style>` tags), `index.css`, `razorpaySdk.js`, and JSX source scans (`0` `createObjectURL`, `0` `data:image`, `0` `dangerouslySetInnerHTML`/`eval`).

| Directive | Storefront (`apps/storefront/vercel.json`) | Admin (`apps/admin/vercel.json`) | Reason / Exception |
|---|---|---|---|
| `default-src` | `'self'` | `'self'` | Deny-by-default baseline |
| `base-uri` | `'self'` | `'self'` | Block `<base>` hijacking |
| `object-src` | `'none'` | `'none'` | Disable plugins/Flash/PDF embeds |
| `frame-ancestors` | `'none'` | `'none'` | Clickjacking protection (pairs with `X-Frame-Options: DENY`) |
| `form-action` | `'self'` | `'self'` | Block off-origin form posts |
| `script-src` | `'self' https://checkout.razorpay.com` | `'self'` | Official Razorpay Checkout SDK only on Storefront; **zero `'unsafe-inline'`, zero `'unsafe-eval'`** |
| `style-src` | `'self' 'unsafe-inline' https://fonts.googleapis.com` | `'self' https://fonts.googleapis.com` | Google Fonts stylesheet; `'unsafe-inline'` on Storefront **only** for Razorpay Checkout modal's runtime-injected `<style>` tags (Admin omits `'unsafe-inline'`) |
| `font-src` | `'self' https://fonts.gstatic.com` | `'self' https://fonts.gstatic.com` | Google Fonts `.woff2` files |
| `img-src` | `'self' https://res.cloudinary.com data:` | `'self' https://res.cloudinary.com` | Cloudinary images; `data:` narrowly on Storefront for inline Razorpay modal SVGs/icons if injected |
| `connect-src` | `'self' https://api.example.com https://api.razorpay.com https://lumberjack.razorpay.com` | `'self' https://api.example.com` | Replace `api.example.com` with `api.<CUSTOM_DOMAIN>`; Razorpay API/telemetry only on Storefront |
| `frame-src` | `https://api.razorpay.com https://checkout.razorpay.com` | `'none'` | Razorpay payment modal/3DS iframe only on Storefront |
| `upgrade-insecure-requests` | Enabled | Enabled | Enforce HTTPS subresource upgrades |

### Staging CSP Verification Checklist (Cannot Be Live-Verified Offline)
- [ ] Replace `https://api.example.com` with staging API origin on Vercel Preview / Staging.
- [ ] Open DevTools Console and verify **zero** CSP violations during browsing, Cloudinary image loads, Google Fonts loads, login/refresh/logout, and Admin media uploads/edits.
- [ ] Complete a full Razorpay **Test Mode** checkout (including 3DS/UPI/card modal, dismiss, and failure paths) verifying no blocked `script-src`, `style-src`, `img-src`, `connect-src`, or `frame-src` entries (note any extra Razorpay bank/ACS redirect origins if needed — Razorpay opens standard redirects or iframes depending on payment method).
- [ ] Confirm `curl -I` / browser DevTools Network tab displays all configured headers on both `/products` and `/inventory`.

---

## 8. Proxy Trust Configuration & Render Verification (`DEPLOY-003`)

- `server/src/app.js`: `app.set('trust proxy', env.trustProxy)` (derived from `TRUST_PROXY`).
- Allowed values: `'false'` (default in `dev`/`test`/`staging`), `'1'`, `'2'`, `'3'`. Wildcard `'true'` is rejected. Mandatory in `NODE_ENV=production`.
- `req.secure`, `req.protocol`, and `req.ip` honor `X-Forwarded-Proto` and `X-Forwarded-For` strictly to the configured hop count (verified in `authIsolation.test.js`: with `TRUST_PROXY=1`, `X-Forwarded-For: 198.51.100.99, 203.0.113.10` resolves to `203.0.113.10`, ignoring the spoofed leftmost IP; with `TRUST_PROXY=false`, forwarded headers are ignored).
- **What to verify on Render:**
  1. Confirm Render's exact reverse-proxy hop count (typically `1` when direct, `2` if Cloudflare orange-cloud proxy sits in front of Render).
  2. Verify `X-Forwarded-Proto: https` arrives from Render's TLS terminator and logs record the real client IP (not `10.x.x.x` internal LB IP or spoofed leftmost header).
  3. Confirm HTTPS staging sets `Secure; HttpOnly; SameSite=Lax` cookies automatically when `STOREFRONT_ORIGIN`/`ADMIN_ORIGIN` use `https://`.

---

## 9. Exact Files Created and Modified

### Created
- `apps/storefront/vercel.json`
- `apps/admin/vercel.json`
- `server/tests/authIsolation.test.js`
- `docs/PHASE_6B_2_REMEDIATION_REPORT.md`

### Modified
- `server/src/config/env.js` — `TRUST_PROXY`, `COOKIE_SECURE`, distinct cookie names (`STOREFRONT_REFRESH_COOKIE_NAME`, `ADMIN_REFRESH_COOKIE_NAME`, `REFRESH_COOKIE_NAME`), `isStaging`, `suppressErrorDetails`, `trustProxy`, `cookieSecure`, distinct prod origin check.
- `server/src/app.js` — `app.set('trust proxy', env.trustProxy)`.
- `server/src/modules/media/media.service.js` — `env.suppressErrorDetails` instead of `env.isProduction` for raw Cloudinary error detail suppression.
- `server/src/modules/auth/refreshToken.model.js` — added `appScope` enum (`storefront`, `admin`, `legacy`) and `{ userId: 1, appScope: 1, revokedAt: 1 }` index.
- `server/src/modules/auth/auth.service.js` — `appScope` binding and `allowedRoles` checks on `register`, `login`, `refresh`, `logout`; cross-scope refusal without cross-app revocation; global `changePassword` revocation retained.
- `server/src/modules/auth/auth.controller.js` — `createAuthController(scopeKey)` with distinct cookie names/paths, host-only cookie options (`env.cookieSecure`, `SameSite=Lax`, `HttpOnly`, no `Domain`), exact matching `clearCookie`, and per-app Origin checks.
- `server/src/modules/auth/auth.routes.js` — exported `storefrontAuthRoutes` (with `/register`), `adminAuthRoutes` (without `/register`), and `legacyAuthRoutes`.
- `server/src/routes/index.js` — mounted `/auth/storefront`, `/auth/admin`, and legacy `/auth`.
- `apps/storefront/src/services/apiClient.js` & `apps/storefront/src/features/auth/authService.js` — switched to `/auth/storefront/*`.
- `apps/admin/src/services/apiClient.js` & `apps/admin/src/features/auth/authService.js` — switched to `/auth/admin/*`.
- `server/.env.example`, `apps/storefront/.env.example`, `apps/admin/.env.example` — documented domain layout, `TRUST_PROXY`, `COOKIE_SECURE`, cookie names, and `vercel.json` `api.example.com` replacement.
- `docs/API_DESIGN.md` — updated §2.2 to document the isolated auth namespaces.
- `docs/IMPLEMENTATION_ROADMAP.md` — marked Phase 6B.2 items complete only.
- `server/tests/setup.js`, `server/tests/env.test.js`, `apps/storefront/src/test/apiClient.test.js`, `apps/admin/src/test/apiClient.test.js` — updated defaults and URL assertions; added 12 new tests (`env.test.js` +6, `authIsolation.test.js` +6).

---

## 10. Tests & Actual Execution Results

| Package | Command | Exit | Result |
|---|---|---:|---|
| `server` | `npm test` | `0` | **20 / 20** test files · **189 / 189** tests passed · `112.52s` |
| `apps/storefront` | `npm test` | `0` | **19 / 19** test files · **62 / 62** tests passed · `24.82s` |
| `apps/storefront` | `npm run build` | `0` | Vite `v6.4.6` · `1647` modules · `8.79s` (`dist/index.html 0.98 kB`, `index-ROszd0V8.css 28.05 kB`, `index-CpinBccl.js 387.00 kB`) |
| `apps/admin` | `npm test` | `0` | **10 / 10** test files · **45 / 45** tests passed · `19.62s` |
| `apps/admin` | `npm run build` | `0` | Vite `v6.4.6` · `1642` modules · `9.08s` (`dist/index.html 0.88 kB`, `index-CtwhnfCr.css 23.87 kB`, `index-kvKoDIkK.js 474.37 kB`) |

**Grand Total:** **49 / 49 test files · 296 / 296 tests passed · 0 failed · 2 / 2 production builds succeeded.**

*Observed stderr diagnostic during `NODE_ENV=staging` test (`authIsolation.test.js`):* `express-rate-limit` emitted `ERR_ERL_CREATED_IN_REQUEST_HANDLER` because `server/src/middleware/rateLimit.js` lazily constructs rate-limit instances on the first non-test request (pre-existing behavior; intentionally left untouched because `RATE-001` is outside Phase 6B.2 scope — address during Phase 6B.3).

---

## 11. Unresolved Risks, External Tasks & Remaining Blockers

- **Remaining production blocker (code/deps):** `DEP-001` (`mongodb 6.22.0` / `mongoose 8.24.15` critical, `zod 3.25.76` high in `server` `--omit=dev`).
- **Remaining external infrastructure tasks:** Provision custom domain + DNS (`shop.`, `admin.`, `api.`), replace `https://api.example.com` in both `vercel.json` files, verify Render proxy hop count and real client IP logging, run live Razorpay Test Mode CSP check, verify cross-browser same-site cookies (Chrome, Safari, Firefox), run Atlas `npm run db:ensure-indexes` + backup restore drill, enable Resend SPF/DKIM/DMARC, configure monitoring/alerts.
- **Unverified assumptions in local tests:** Vercel's edge router regex execution was validated using Node's `RegExp`, not on a live Vercel deploy; CSP was validated statically against built HTML/CSS/source, not against Razorpay's live hosted iframe/bank redirect flows; `express-rate-limit` `ERR_ERL_CREATED_IN_REQUEST_HANDLER` should be fixed when addressing `RATE-001`.
- **Untouched out-of-scope findings:** `DEP-001`, `DEP-002`, `DEP-003`, `PAY-002`, `MEDIA-001`, `MEDIA-002`, `ORDER-001`, `RATE-001`, `SEC-002`, `SCHED-001`, `LOG-001`, `USER-001`, `DOC-001`.

**Overall Production Decision:** Still **HOLD** pending `DEP-001` remediation, custom-domain provisioning, replacing `api.example.com` in both `vercel.json` files, and live staging verification. Phase 6B.3 has **not** been started.
