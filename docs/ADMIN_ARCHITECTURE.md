# Admin Dashboard Architecture (`apps/admin`)

> **Phase 5A — Foundation & Authentication Complete**  
> Dedicated React + Vite + Tailwind CSS operations console for store `admin` and `staff` accounts. Strictly isolated from `apps/storefront`.

---

## 1. Directory Structure

```text
apps/admin/
├── index.html
├── package.json               # Independent package (same React 18 / Vite 6 / Tailwind 3 / Vitest versions)
├── package-lock.json
├── vite.config.js             # Dev server on port 5174 (matches backend ADMIN_ORIGIN) + optional /api proxy
├── tailwind.config.js         # Operations palette (slate alabaster canvas, dark charcoal sidebar, terracotta accent)
├── postcss.config.js
├── .env.example               # VITE_API_BASE_URL, VITE_STORE_NAME
└── src/
    ├── main.jsx               # React StrictMode root
    ├── styles/index.css
    ├── app/
    │   ├── App.jsx            # ErrorBoundary + AdminAuthProvider + RouterProvider
    │   ├── router.jsx         # /login, /, /products, /categories, /brands, /inventory, /orders, /media, /settings
    │   └── ErrorBoundary.jsx
    ├── lib/
    │   ├── config.js          # Supports absolute API URL or relative proxy path (/api/v1)
    │   ├── errors.js          # ApiError + user-friendly error mapping
    │   └── tokenStore.js      # In-memory access JWT ONLY (never localStorage/sessionStorage)
    ├── services/
    │   └── apiClient.js       # Credentials included, single-flight 401 refresh, retry-once, 401-only expiry
    ├── context/
    │   └── AdminAuthContext.jsx # Refresh -> /auth/me restore, admin/staff role guard, confirmed logout
    ├── features/
    │   └── auth/
    │       ├── roles.js       # Centralized lowercase role checks ('admin' | 'staff') matching backend USER_ROLES
    │       ├── authService.js # /auth/login, /auth/refresh, /auth/logout, /auth/me
    │       ├── authValidation.js
    │       └── AdminRouteGuards.jsx
    ├── components/
    │   ├── ui/                # Button, Input, PasswordInput, Badge, Card, LoadingState
    │   └── layout/            # AdminLayout (responsive sidebar, mobile drawer, header, profile menu + logout)
    ├── pages/
    │   ├── AdminLoginPage.jsx
    │   ├── OverviewPage.jsx   # Welcome + honest planned-section placeholders (zero fake metrics)
    │   ├── SectionPlaceholderPage.jsx
    │   └── NotFoundPage.jsx
    └── test/                  # Vitest + React Testing Library suite
```

---

## 2. Authentication, Roles & Token Lifecycle

- **Backend Endpoints Reused (zero new endpoints):** `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me`.
- **Roles (`src/features/auth/roles.js`):** Matches backend lowercase enum (`['customer', 'staff', 'admin']`). Only `'admin'` and `'staff'` (with `isActive !== false` and valid `id`) pass `isAdminUser()`. Customer accounts, missing roles, uppercase/malformed strings, and inactive accounts are rejected. Backend middleware remains authoritative.
- **Token Storage:** Access JWTs stay strictly in memory (`tokenStore.js`). Refresh tokens remain in the backend-managed `HttpOnly`, `SameSite=Lax`, `Path=/api/v1/auth` cookie sent via `credentials: 'include'`. Nothing is persisted to `localStorage` or `sessionStorage`.
- **Session Restoration:** Guarded against React 18 `StrictMode` double-mount. Calls `POST /auth/refresh` (with `notifyOnFailure: false`), then calls `GET /auth/me` to verify authoritative identity and role. Network/5xx errors preserve local state and expose a retryable `sessionError`; invalid `customer`/non-panel sessions during silent restore clear only the in-memory token without revoking a potentially shared localhost customer cookie. Explicit disallowed logins perform best-effort `/auth/logout` cleanup before rejecting with `403 ADMIN_PANEL_FORBIDDEN`.
- **API Client (`src/services/apiClient.js`):** Single-flight refresh lock, retry-at-most-once on `401` (skipping `/auth/login`, `/auth/refresh`, `/auth/logout`, and `INVALID_CREDENTIALS`). Expires local session **only** on definitive HTTP `401` refresh failures; network, `5xx`, and unexpected non-`401` responses fail safely without logging the operator out.
- **Confirmed Logout:** Clears local state only after `POST /auth/logout` succeeds (or definitively confirms the session is already invalid via `401`). Coalesces concurrent logout calls and preserves the session on network/5xx errors.

---

## 3. Local Development Setup

```bash
cd apps/admin
cp .env.example .env
npm install
npm run dev      # http://localhost:5174 (matches backend ADMIN_ORIGIN)
npm test         # Vitest + React Testing Library (jsdom)
npm run build    # Production bundle in dist/
```

---

## 4. Cross-Origin Cookie & CORS Deployment Considerations

- Backend `server/src/app.js` already allowlists `[STOREFRONT_ORIGIN, ADMIN_ORIGIN]` with `credentials: true` (no wildcard).
- **Local dev:** `localhost:5173`, `localhost:5174`, and `localhost:5000` are same-site (`localhost`), so `SameSite=Lax` cookies work directly across ports. However, ports on `localhost` **share the host cookie jar** for `/api/v1/auth`, so signing into admin and storefront in the same browser profile replaces the shared refresh cookie. Use separate browser profiles during simultaneous testing, or evaluate a dedicated cookie name in Phase 6.
- **Production (Phase 6 consideration):** `SameSite=Lax` + `Secure` + `HttpOnly` requires the admin app and API to be **same-site** over HTTPS (e.g., `admin.example.com` + `api.example.com`, or reverse-proxying `/api` under `admin.example.com`). Do **not** weaken `SameSite`, `Secure`, `HttpOnly`, or CORS allowlists. If deploying on separate registrable domains, route `/api` through a same-origin reverse proxy or revisit cookie policy explicitly in Phase 6.

---

## 5. Deferred to Later Phase 5 Milestones

All business modules remain placeholders in Phase 5A:
- Dashboard analytics, sales/revenue charts, KPIs, and manual-review summary
- Products & variants CRUD, Categories CRUD, Brands CRUD
- Media upload & deletion (Cloudinary)
- Inventory levels, adjustments, and audit ledger
- Orders fulfillment queue, store-counter payment collection, and admin refunds
- Store settings, customers, staff management, and notifications monitoring
