# Customer Storefront Architecture (`apps/storefront`)

> **Phase 4 — Milestones 4A–4F Complete**  
> Separate React + Vite + Tailwind CSS customer storefront for the single physical cosmetics store (in-store pickup only — zero shipping/delivery).

---

## 1. Directory Structure

```text
apps/storefront/
├── index.html                 # Metadata + Cormorant Garamond / Inter font pairing
├── package.json               # React 18, Vite 6, Tailwind 3, React Router 6, Lucide, Vitest
├── vite.config.js             # Dev server on port 5173 (matches backend STOREFRONT_ORIGIN) + jsdom test config
├── tailwind.config.js         # Design tokens (warm alabaster canvas, espresso ink, rose-terracotta accent)
├── postcss.config.js
├── .env.example               # VITE_API_BASE_URL, VITE_STORE_NAME, VITE_STORE_PICKUP_LABEL
└── src/
    ├── main.jsx
    ├── app/
    │   ├── App.jsx            # ErrorBoundary + FeedbackProvider + CartProvider + AuthProvider + RouterProvider
    │   ├── router.jsx         # Route definitions (/, /products, /categories, /brands, /cart, /login, /register, /account, /checkout, *)
    │   └── ErrorBoundary.jsx  # Safe top-level recovery without logging sensitive session data
    ├── styles/index.css       # Tailwind base rules & focus-visible accessibility defaults
    ├── lib/
    │   ├── config.js          # Env reading & URL normalization
    │   ├── tokenStore.js      # In-memory access JWT holder (NEVER localStorage/sessionStorage)
    │   ├── errors.js          # ApiError & user-friendly error mapping
    │   └── format.js          # Integer-paise INR formatter (no client pricing math)
    ├── services/
    │   └── apiClient.js       # Fetch wrapper matching backend envelope + single-flight 401 refresh lock
    ├── context/
    │   ├── FeedbackContext.jsx # Accessible aria-live toast feedback provider
    │   ├── CartContext.jsx     # Guest localStorage & authenticated server-synced cart provider
    │   └── AuthContext.jsx     # Customer-only auth, in-memory token, restore/logout/profile provider
    ├── hooks/
    │   └── useAsync.js        # AbortController-backed async state hook
    ├── components/
    │   ├── ui/                # Button, Input, Badge, Card, Dialog, Spinner, Skeleton, Empty/Error/Loading states
    │   └── layout/            # Header (announcement bar + mobile drawer), Footer, StorefrontLayout
    ├── features/
    │   ├── auth/              # authService, authValidation, PasswordInput, RouteGuards
    │   ├── brands/
    │   ├── cart/              # guestCartStorage, cartService, QuantityControl
    │   ├── categories/
    │   └── products/
    ├── pages/                 # Home, Products, ProductDetail, Categories, Brands, Cart, Login, Register, Account, Placeholder, NotFound
    └── test/                  # Vitest + React Testing Library setup & Milestones 4A–4D tests
```

---

## 2. Environment Variables

Copy `apps/storefront/.env.example` to `apps/storefront/.env`:

- `VITE_API_BASE_URL` — Backend REST base URL including `/api/v1` (default: `http://localhost:5000/api/v1`). Must match backend CORS `STOREFRONT_ORIGIN` (`http://localhost:5173` in local dev).
- `VITE_STORE_NAME` — Public storefront display name.
- `VITE_STORE_PICKUP_LABEL` — Announcement/policy banner confirming in-store pickup only.

No secrets, Razorpay key secrets, webhook secrets, or email API keys belong in `apps/storefront/`.

---

## 3. API Client & Authentication Handling

`src/services/apiClient.js` aligns directly with the backend contract:
- Parses `{ success, data, pagination, meta: { requestId } }` and throws `ApiError` on `{ success: false, error: { code, message, details } }`.
- Returns `data: null` cleanly for `204 No Content` (e.g., `POST /api/v1/auth/logout`).
- Always sends `credentials: 'include'` so the backend's `HttpOnly`, `SameSite=Lax`, `Path=/api/v1/auth` refresh cookie travels automatically.
- Stores access JWTs **strictly in memory** via `src/lib/tokenStore.js` — never in `localStorage` or `sessionStorage`.
- On `401` (excluding `/auth/login`, `/auth/register`, `/auth/refresh`, `/auth/logout`, and `INVALID_CREDENTIALS`), coordinates a **single-flight** `POST /auth/refresh` promise so concurrent expired requests trigger only one refresh call, then retries once with the fresh token. Only a **definitive HTTP `401`** from `/auth/refresh` clears the in-memory token and notifies `sessionExpiredHandler` once per shared refresh attempt (preserving the original `401` error). Network failures, HTTP `5xx`, and unexpected non-`401` responses (e.g., `429`) fail safely without clearing the existing token or expiring the session, surfacing the temporary error instead.
- Accessible UI dialogs (`src/components/ui/Dialog.jsx`) move initial focus inside the modal, trap `Tab`/`Shift+Tab` focus, close on `Escape`, restore focus to the previously focused element, and clean up keyboard listeners on close/unmount.

> **CORS header note (updated in Phase 4E.1):** `server/src/app.js` CORS `allowedHeaders` now includes `X-Guest-Token`, so `GET /api/v1/orders/guest` sends the guest access token exclusively via header (never in request URLs/query strings).

---

## 4. Product Discovery Architecture (Milestone 4B)

### Endpoints Integrated (Public, `skipAuthRefresh: true`)
- `GET /api/v1/products` — query params: `q`, `category` (slug), `brand` (slug), `minPrice` (integer paise), `maxPrice` (integer paise), `inStock` (`'true'`), `sort` (`newest` | `price_asc` | `price_desc` | `name_asc`), `page`, `limit`.
- `GET /api/v1/products/:slug` — single active product with active `variants[]`.
- `GET /api/v1/categories?format=tree` — active category hierarchy (`children[]`).
- `GET /api/v1/brands?q=...` — active brands and Cloudinary logos.

### Key Behaviors
- **Home (`/`):** Displays live categories, brands, and **New Arrivals** (8 newest active products via `sort=newest&limit=8`, since no dedicated featured endpoint exists). Zero hardcoded products.
- **Listing (`/products`):** URL search parameters preserve filter/sort/page state (`minPrice`/`maxPrice` stored as readable rupee strings in URL and converted via exact string parsing `rupeesToPaise()` before sending integer paise to the backend). Search input debounces `300ms`; any filter or sort change resets `page` to `1`. Both `AbortController` and a monotonic sequence guard prevent stale slow responses from overwriting newer results.
- **Price Display:** `formatPriceRange(minPricePaise, maxPricePaise)` shows a single INR price when equal or a range when variants differ.
- **Variant Selector (`/products/:slug`):** Renders strictly from backend `optionNames`, `variants[]`, `swatchHex`, `pricePaise`, `mrpPaise`, `availableQuantity`, and `inStock`. Out-of-stock/unavailable options cannot be selected; switching options selects an available matching variant when possible. Add-to-cart wired to `CartContext` in Milestone 4C.

- **Complete:** Customer storefront Milestones 4A–4F (foundation, product discovery, cart + batch hydration, authentication/session management, pickup-only checkout/Razorpay, order history/detail/guest lookup/cancellation). Next phase: **Phase 5 — Admin Dashboard (`apps/admin`)** *(not started)*.

---

## 5. Cart Architecture & Auth Integration (Milestones 4C–4C.1)

- **Guest mode (`src/features/cart/guestCartStorage.js`):** Persists **only** `[{ variantId, quantity }]` under versioned key `cosmetics_guest_cart_v1`. Strips stray price/name/image/stock fields, recovers cleanly from malformed JSON or storage errors, validates 24-hex ObjectIds, combines duplicates, clamps quantities to `[1, 99]`, and caps unique items at `50` (matching backend `mergeCartSchema`).
- **Guest live hydration (`src/features/cart/cartService.js`):** Calls the dedicated public read-only batch-lookup endpoint `POST /api/v1/products/variants/lookup` with up to 50 `variantId`s in a single request (no catalog page-scan limit). Only active, non-archived products and variants are returned; missing/inactive/archived IDs appear in `unavailableVariantIds` and are rendered as unavailable with `null` prices. Prices, names, images, and availability are always server-derived.
- **Authenticated mode (`src/context/CartContext.jsx`):** Uses existing `apiClient` for `GET /api/v1/cart`, `POST /api/v1/cart/items`, `PATCH /api/v1/cart/items/:variantId`, `DELETE /api/v1/cart/items/:variantId`, `DELETE /api/v1/cart`, and `POST /api/v1/cart/merge`. Protects against synchronous double-clicks (`mutatingRef`) and stale responses (`reqSeqRef`).
- **Milestone 4D Integration (`src/context/AuthContext.jsx`):** On customer login, registration, and silent session restoration (for `role === 'customer'`), `AuthProvider` calls `activateAuthenticatedSession(user.id)` to deduplicate concurrent merges, skip repeat merges for the same session, call `POST /cart/merge` when guest items exist, clear guest `localStorage` **only on success** (preserving it on failure with `mergeError`), and refresh `GET /cart`. On logout, password change, or definitive session expiry, it calls `resetToGuestMode()` so previous customer items never leak while preserving unmerged guest items.

---

## 6. Customer Authentication & Session Management (Milestone 4D)

- **In-memory tokens only (`src/lib/tokenStore.js` + `src/context/AuthContext.jsx`):** Access JWTs are held exclusively in memory and synced to React via `subscribeAccessToken()`. Refresh tokens stay strictly in the backend's `HttpOnly`, `SameSite=Lax`, `Path=/api/v1/auth` cookie sent via `credentials: 'include'`. No tokens are written to `localStorage` or `sessionStorage`.
- **Single-flight refresh & session restoration (`src/services/apiClient.js`):**
  - `apiClient.refreshSession({ notifyOnFailure })` shares one `activeRefreshState` lock across concurrent callers and returns `{ status: 'authenticated' | 'unauthenticated' | 'server_error' | 'temporary_error' | 'network_error', accessToken, user, error }`.
  - On app mount, `AuthProvider` runs one guarded `POST /auth/refresh` (safe under React 18 `StrictMode` double-mount) with `notifyOnFailure: false` so guests initialize silently, while network/server/temporary errors set a distinct retryable `sessionError`.
  - On `401` for authenticated requests (excluding `/auth/login`, `/auth/register`, `/auth/refresh`, `/auth/logout`, and `INVALID_CREDENTIALS`), `apiClient` refreshes once and retries the original request at most once. Only definitive HTTP `401` refresh failures clear the token and invoke `sessionExpiredHandler` at most once per shared attempt; temporary failures (`network_error`, `server_error`, `temporary_error`) preserve local auth/cart state and propagate the temporary error.
  - Logout (`POST /api/v1/auth/logout`) clears local state and resets cart to guest mode **only** when the backend confirms sign-out (or definitively reports the refresh session is already invalid via HTTP `401` + backend refresh-token error code). Network/server failures preserve authenticated state and cart mode and surface a retryable error.
- **Customer-only storefront isolation:** `AuthProvider` rejects non-customer (`role !== 'customer'`) accounts on explicit login/register (with best-effort cookie cleanup) and ignores them silently during mount restoration (without revoking a shared localhost staff/admin cookie).
- **Routes & UI:**
  - `/login` & `/register` (`GuestOnlyRoute`) — field validation aligned with backend Zod schemas, `PasswordInput` visibility toggles, duplicate-submit ref guards, safe relative redirect preservation (`getSafeRedirectPath()`).
  - `/account` (`ProtectedRoute`) — waits for `isInitializing` before redirecting; loads `GET /auth/me`, displays read-only email, updates name/phone (`PATCH /auth/me`, sending `null` when clearing phone), supports password changes (`POST /auth/change-password`) with session reset & redirect to `/login`, and signs out cleanly. Order history remains reserved for Milestone 4F.
- **CORS/Cookie note:** Existing backend `server/src/app.js` CORS (`credentials: true`, `STOREFRONT_ORIGIN`) and `auth.controller.js` cookie settings already support Milestone 4D with zero backend changes required.

---

## 7. Checkout, Payments & Guest Order Access (Milestone 4E)

- **Pickup-Only Checkout (`/checkout`):** Supports authenticated customers (omits `items` so the backend uses the server cart; displays saved profile summary) and guests (`name`, `email`, `phone` + `{ variantId, quantity }` items). Collects optional `pickupNotes` (max `500` chars). Zero shipping address, delivery options, shipping fees, hardcoded GST/tax rates, or hardcoded reservation TTLs.
- **Payment Methods:**
  - `PAY_AT_STORE` — reserves stock via `POST /api/v1/orders`, confirms order with payment pending at store counter (no `CASH`/`UPI`/`CARD` selector), never loads Razorpay SDK.
  - `RAZORPAY` — creates local order first, calls `POST /api/v1/payments/razorpay/create-order`, dynamically loads official `https://checkout.razorpay.com/v1/checkout.js` (deduplicated singleton with failure recovery), opens Checkout strictly with server-returned `keyId`/`razorpayOrderId`/`amountPaise`/`currency`, and submits callback fields to `POST /api/v1/payments/razorpay/verify` (guest `token` passed strictly in the JSON **body**, avoiding CORS issues with `X-Guest-Token`).
- **Webhook-Authoritative Confirmation (`/orders/:orderRef`):** Browser verification returning `awaitingWebhook: true` is **never** treated as paid. The page shows *"Payment verification received — confirmation pending"* and runs bounded polling (`3s` interval, max `10` attempts) using `GET /api/v1/orders/:orderId` (authenticated) or `GET /api/v1/orders/guest?orderNumber=...` with the token in **`X-Guest-Token`** header (guest — never in query strings or URLs). Polling stops on terminal/stable states, `needsManualReview`, max attempts, or unmount; temporary errors preserve the last known status. Ambiguous initiation outcomes (`PAYMENT_INITIATION_AMBIGUOUS`, `PAYMENT_INITIATION_PENDING_RECONCILIATION`, `PAYMENT_INITIATION_IN_PROGRESS`) never auto-retry.
- **Reload-Safe Idempotency Strategy (`src/features/checkout/checkoutIdempotencyStorage.js`):** Generates a random key (`crypto.randomUUID()`) per logical checkout fingerprint (`mode`, `paymentMethod`, `pickupNotes`, `guest` contact, sorted `items`) and persists **only** `{ digest, key, savedAt }` in tab-scoped `sessionStorage` (`cosmetics_checkout_idempotency_v1`), where `digest` is the SHA-256 hex digest of the fingerprint (no raw contact details stored). Fails closed if `sessionStorage` cannot persist the key. Reuses the same key across retries/reloads for identical payloads, rotates on any change, blocks duplicate clicks synchronously, and retires the key only after order creation/recovery completes and (for guests) the guest access token is persisted.
- **Checkout Total Presentation:** Displays `Items subtotal` only — never labeling the subtotal as an estimated or final total. Applicable tax and final payable total are calculated authoritatively by the server and displayed on `/orders/:orderRef`.
- **Guest Token Storage Decision:** Stores guest `guestAccessToken` values strictly in tab-scoped **`sessionStorage`** (`cosmetics_guest_orders_v1`, capped at 20 entries) — never in URLs, query strings, history, Referer headers, `localStorage`, guest cart storage, or logs. Cleared when the browser tab closes. *(Trade-off: closing the tab loses local access until the customer uses their email link/contacts the shop; XSS risk on the storefront origin is mitigated by React escaping and CSP.)*
- **Cart Clearing:** Authenticated cart refreshes via `refreshCart()` after order creation (server clears transactionally); guest cart clears **only** after order creation succeeds **and** `guestAccessToken` is persisted in `sessionStorage`.
- **Customer Order History, Details, Guest Lookup & Cancellation (Milestone 4F):**
  - `/account/orders` (`ProtectedRoute` -> `OrdersPage`) — paginated reverse-chronological listing (`GET /api/v1/orders?page=&limit=10&orderStatus=`) with status filter, `AbortController` + monotonic stale-response guard, and loading/empty/error/retry states.
  - `/account/orders/:orderId` (`ProtectedRoute` -> `OrderDetailPage`) — renders immutable backend snapshots (`OrderSnapshotView`) including SKU, option values, unit prices, tax snapshot, totals, payment/reservation/refund status explanations, and resume link for eligible unpaid Razorpay orders.
  - `/orders/lookup` (`GuestOrderLookupPage`) — lists orders stored in tab-scoped `sessionStorage` (`listGuestOrderEntries()`, never exposing raw tokens), fetches via `GET /api/v1/orders/guest?orderNumber=...` with `X-Guest-Token` header only, and shows a clear recovery notice when no tab token is present (no insecure email or order-number-only lookup).
  - Self-cancellation (`OrderCancelSection`) — visible only for unpaid orders in `PENDING_PAYMENT`, `CONFIRMED`, or `PACKING` (backend remains authoritative), gated by accessible `<Dialog>` confirmation with synchronous double-submit protection; sends `POST /api/v1/orders/:orderId/cancel` (authenticated) or `POST /api/v1/orders/guest/cancel` with `token` strictly in the JSON **body** (guest), refreshes order details afterward, and never promises immediate refunds.

---

## 8. Local Development & Testing

```bash
cd apps/storefront
cp .env.example .env
npm install
npm run dev      # http://localhost:5173
npm test         # Vitest + React Testing Library (jsdom)
npm run build    # Production bundle in dist/
```
