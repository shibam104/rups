# System Architecture — Cosmetics Store E-Commerce & Pickup Platform

> **Phase 0 Deliverable** — Architecture and engineering plan only. No application code exists yet.  
> **Scope:** Single physical cosmetics retail store with customer storefront, separate admin dashboard, automatic inventory management, Razorpay online payments, pay-at-store-pickup, and in-store order collection.

---

## 1. Requirements Analysis

### 1.1 Business & Functional Requirements
| ID | Requirement | Primary Actor | Notes |
| --- | --- | --- | --- |
| FR-1 | Public product catalog with categories, brands, **variants (shades/sizes/packs)**, prices, stock availability, and images | Customer | Search, filter, sort, pagination |
| FR-2 | Registered customer accounts **and guest checkout** | Customer / Guest | Guest orders tracked via unguessable hashed access token |
| FR-3 | Shopping cart and server-validated checkout | Customer / Guest | Prices, taxes, and stock always recomputed server-side |
| FR-4 | Online payment via Razorpay | Customer / Guest | Server creates Razorpay order; webhook is source of truth |
| FR-5 | Pay-at-store-pickup payment option | Customer / Guest | Reserves variant stock for configurable pickup window (default 24h) |
| FR-6 | In-store order collection workflow (verify order / pickup code, record tender `CASH`/`UPI`/`CARD`, mark collected) | Admin / Staff | No shipping/courier integration required |
| FR-7 | Automatic variant-level inventory management with reservation, deduction, release, per-variant low-stock thresholds, and audit history | System | Must prevent overselling under concurrent checkouts |
| FR-8 | Separate admin dashboard with **`admin`** (full) and **`staff`** (fulfillment/pickup only) roles | Admin / Staff | Deployed or routed separately from customer storefront |
| FR-9 | Image management via Cloudinary | Admin | Product, variant, category, and brand images |
| FR-10 | Transactional **email** notifications (order confirmation, guest link, ready-for-pickup, cancellation, expiry) | System | SMS & WhatsApp deferred post-v1 |
| FR-11 | Production-ready REST API using Node.js + Express (ES modules) and MongoDB + Mongoose | System | Deployable to managed cloud infrastructure |

### 1.2 Non-Functional Requirements
- **Inventory:** Every sellable SKU lives in `product_variants`. Parent `products` documents never own pricing or stock counters.
- **Financial Integrity:** Frontend prices, totals, discounts, and payment-success claims are never trusted. Order snapshots preserve historical pricing and product metadata.
- **Idempotency:** Razorpay webhooks and order/payment state transitions must be safe to replay without double-deducting stock or duplicating ledger entries.
- **Security:** Defense-in-depth across auth, RBAC, input validation, webhook signature verification, upload validation, CORS, and rate limiting.
- **Observability:** Structured JSON logging, request correlation IDs, audit logs for inventory and admin actions, and health/readiness endpoints.
- **Maintainability:** Modular monolith with clear separation between routes, middleware, controllers, services, and models.
- **Simplicity:** Single-store scope — avoid premature microservices, multi-tenant abstractions, or shipping logistics complexity.

### 1.3 Explicit Non-Goals (Out of Scope for v1)
To avoid inventing unnecessary features:
- Multi-vendor / marketplace / multi-branch store support.
- Courier/shipping rate calculation, tracking numbers, or delivery zones.
- SMS and WhatsApp notification integrations (email only in v1).
- Batch/lot & expiry date tracking (deferred to post-v1; see `PHASE_0_1_DECISIONS.md` §5).
- Loyalty points, subscriptions, flash-sale queues, or complex promo engines (unless explicitly requested later).
- Real-time chat, product reviews/Q&A, or wishlist sync (deferrable post-MVP).
- Mobile native apps (responsive web first).

---

## 2. High-Level System Architecture

The system uses a **Modular Monolith** architecture: a single Node.js/Express backend organized into cohesive domain modules, paired with two React + Vite + Tailwind CSS frontends (customer storefront and admin dashboard).

```mermaid
flowchart LR
    subgraph Clients["Clients (React + Vite + Tailwind)"]
        Store["Customer Storefront"]
        Admin["Admin Dashboard"]
    end

    subgraph Edge["Edge / Reverse Proxy (HTTPS)"]
        Proxy["TLS / CDN / Static Hosting"]
    end

    subgraph Backend["Node.js + Express API (ES Modules)"]
        MW["Middleware\n(CORS, Helmet, RateLimit, Auth, Validate, Error)"]
        Routes["REST Routes (/api/v1/*)"]
        Ctrl["Controllers"]
        Svc["Domain Services\n(Catalog, Cart, Order, Payment, Inventory, Sales, Media)"]
        Jobs["Background Jobs\n(Reservation Expiry, Reconciliation)"]
    end

    subgraph Data["Data & External Services"]
        Mongo["MongoDB Atlas\n(Replica Set - Transactions Enabled)"]
        RZP["Razorpay Gateway"]
        CLD["Cloudinary Media CDN"]
    end

    Store --> Proxy
    Admin --> Proxy
    Proxy --> MW --> Routes --> Ctrl --> Svc
    Svc --> Mongo
    Jobs --> Svc
    Svc --> RZP
    RZP -. "Signed Webhooks\n(raw body)" .-> Routes
    Svc --> CLD
    Store -. "Optimized Image Delivery" .-> CLD
```

### 2.1 Why Modular Monolith?
- **Strong consistency:** MongoDB transactions span orders, inventory, reservations, and ledger records in one database without distributed sagas.
- **Operational simplicity:** One API deployment, one environment config, one CI/CD pipeline, lower hosting cost.
- **Clear evolution path:** Strict module boundaries mean a high-load domain (e.g., reporting or notifications) could be extracted later without rewriting business rules.
- **Trade-off:** All modules share the same Node.js process, CPU, and memory. Mitigation: stateless API design (horizontal scaling behind a load balancer when needed), pagination limits, and offloading heavy image delivery to Cloudinary.

### 2.2 Frontend Separation Strategy
Two independent Vite apps inside a single repository (recommended workspace layout) or two repositories:
- `apps/storefront` — public customer-facing e-commerce site (SEO-friendly metadata, lightweight bundle, mobile-first). **Milestone 4A foundation implemented**; see [STOREFRONT_ARCHITECTURE.md](file:///d:/rup/docs/STOREFRONT_ARCHITECTURE.md).
- `apps/admin` — separate admin dashboard (distinct origin/subdomain such as `admin.example.com`, stricter CSP/CORS, no public indexing).
- **Trade-off vs. single React app with `/admin` routes:** Separate builds isolate admin bundle code from customers, reduce accidental route/auth leakage, and allow independent deployment. Slight cost: duplicating or sharing a small set of UI/API config utilities (easily solved with a lightweight `packages/shared` folder or minimal duplication).

---

## 3. Repository & Directory Structure (Planned)

No code is created in Phase 0. The planned layout for Phase 1 is:

```text
/
├── apps/
│   ├── storefront/          # React + Vite + Tailwind (customer)
│   └── admin/               # React + Vite + Tailwind (admin)
├── server/                  # Node.js + Express (ES modules: "type": "module")
│   ├── src/
│   │   ├── config/          # env validation, db connection, razorpay, cloudinary, logger
│   │   ├── middleware/      # auth, rbac, validate, rateLimit, errorHandler, requestId, rawBody
│   │   ├── modules/
│   │   │   ├── auth/
│   │   │   ├── users/
│   │   │   ├── categories/
│   │   │   ├── brands/
│   │   │   ├── products/
│   │   │   ├── cart/
│   │   │   ├── inventory/
│   │   │   ├── orders/
│   │   │   ├── payments/
│   │   │   ├── media/
│   │   │   ├── notifications/
│   │   │   ├── settings/
│   │   │   └── reports/
│   │   ├── jobs/            # reservation expiry & payment reconciliation workers
│   │   ├── utils/           # AppError, asyncHandler, money helpers, pagination, pickupCode
│   │   ├── routes/          # root /api/v1 router + /health, /ready
│   │   ├── app.js           # Express app factory (testable without listening)
│   │   └── server.js        # Bootstrap, graceful shutdown, signal handling
│   └── package.json
└── docs/                    # Phase 0 architecture & engineering docs
```

Inside each `server/src/modules/<domain>/`:
```text
<domain>/
├── <domain>.model.js        # Mongoose schema & indexes (only if module owns collections)
├── <domain>.routes.js       # Express Router definitions + middleware wiring
├── <domain>.controller.js   # HTTP layer: parse req, call service, format res
├── <domain>.service.js      # Business logic, transactions, cross-service orchestration
└── <domain>.validation.js   # Zod/Joi schemas for params, query, body
```

### Layering Rules
1. **Routes** declare paths, HTTP methods, auth/RBAC, rate limits, validation, and controller references. Zero business logic.
2. **Controllers** translate HTTP (`req.body`, `req.params`, `req.query`, `req.user`) into plain service arguments and map service results to HTTP status codes/responses. Never import Mongoose models directly.
3. **Services** own business rules, state transitions, MongoDB transactions, external API calls, and cross-module coordination. Never access `req` or `res`.
4. **Models** define schemas, constraints, and indexes. Avoid putting cross-collection orchestration or external API calls in Mongoose hooks.
5. **Cross-module access** happens through the target module's **service**, not by reaching into another module's Mongoose model directly (except narrow read-only populate references where documented).

---

## 4. Backend Modules & Responsibilities

| Module | Owns Collections | Primary Responsibilities |
| --- | --- | --- |
| `auth` | `refresh_tokens` (or session records) | Register, login, token refresh/rotation, logout, password change, rate-limited auth flows |
| `users` | `users` | Customer profile read/update, admin customer lookup (roles: `customer`, `staff`, `admin`) |
| `categories` | `categories` | Hierarchical/flat product categories, slug uniqueness, active/inactive toggle |
| `brands` | `brands` | Cosmetics brand metadata, slug uniqueness, logo image reference, active/inactive toggle |
| `products` | `products`, `product_variants` | Parent product metadata + sellable variants (`sku`, `pricePaise`, `mrpPaise`, `optionValues`, stock counters, per-variant `lowStockThreshold`), images, search/filter queries, soft-archive |
| `cart` | `carts` | Persistent authenticated customer cart (`variantId` + quantity only, no trusted prices); guest carts live client-side and validate server-side on checkout |
| `inventory` | `inventory_transactions` (updates `product_variants` stock fields) | Atomic variant stock reservation, deduction/commit, release, restock, damage/shrinkage adjustment, per-variant low-stock queries, immutable audit ledger |
| `orders` | `orders`, `counters` | Server-side checkout pricing, configurable tax calculation, immutable variant/product snapshots, guest order token hashing, pickup code generation, lifecycle transitions, cancellation, expiry |
| `payments` | `payments`, `webhook_events` | Razorpay order creation, payment signature check, raw-body `/api/v1/webhooks/razorpay` mounted before `express.json()` and outside API rate limiting with fenced `leaseToken` idempotent webhook processing (including `refund.processed`), admin-only persist-first accepted & independent orphan refunds (`refund.service.js`), single-timer `jobs/scheduler.js` running `expireOverdueReservations` + `reconcilePayments.job.js` (including `reconcileRefunds`) sequentially, pay-at-store settlement (`CASH`/`UPI`/`CARD`) |
| `media` | `media_assets` | Server-validated image decoding (`sharp`), upload/delete, `AVAILABLE`/`DELETING` registry lifecycle eliminating attachment/deletion races |
| `notifications` | `notifications` | Transactional email outbox written atomically inside business transactions (`$setOnInsert` upsert), isolated Resend REST adapter (lazy init, zero extra SDK), escaped HTML/plain-text pickup-only templates, fenced `leaseToken` background worker with `$lt: ['$attemptCount', '$maxAttempts']` claim guard, `failExhaustedNotifications()` recovery, and exponential backoff + jitter integrated into single-timer `jobs/scheduler.js`. SMS/WhatsApp/push deferred |
| `settings` | `store_settings` | Configurable reservation TTL defaults (15m online / 24h pickup), extensible tax settings (`NONE`/`INCLUSIVE`/`EXCLUSIVE`), guest pickup anti-abuse cap |
| `reports` | — (read-only aggregations) | Admin-only dashboard sales summaries, daily/monthly revenue, top variants/products, payment-tender split, low-stock alerts |

> **Authoritative Collection Count:** Exactly **15** MongoDB collections (`users`, `refresh_tokens`, `categories`, `brands`, `products`, `product_variants`, `carts`, `orders`, `payments`, `inventory_transactions`, `webhook_events`, `counters`, `store_settings`, `media_assets`, `notifications`). Module `reports` owns **0** collections.  
> **Phase 0.1 / 0.2 Updates:** See [PHASE_0_1_DECISIONS.md](file:///d:/rup/docs/PHASE_0_1_DECISIONS.md) and [PHASE_0_2_REVIEW.md](file:///d:/rup/docs/PHASE_0_2_REVIEW.md).

---

## 5. Cross-Cutting Technical Decisions & Trade-Offs

| Decision | Chosen Approach | Alternative Considered | Rationale & Trade-Off |
| --- | --- | --- | --- |
| Architecture style | Modular monolith | Microservices | Lower complexity, single DB transactions for order+inventory; scales vertically and horizontally when stateless |
| Module system | ES Modules (`"type": "module"`) | CommonJS | Explicit requirement; native standard, clean imports |
| Monetary representation | Integer minor units (**paise**, e.g. `49900` = ₹499.00) | Floating-point `Number` or `Decimal128` | Eliminates IEEE-754 rounding bugs; matches Razorpay's API directly (`amount` in paise) |
| Order, payment & reservation state | Three separate status fields (`orderStatus`, `paymentStatus`, `reservationStatus`) | Single combined status enum | Required by architecture; cleanly models combinations like `READY_FOR_PICKUP` + `PENDING` + `RESERVED` (pay-at-store) or `CANCELLED` + `REFUND_PENDING` + `COMMITTED` |
| Transactions | MongoDB multi-document transactions (Replica Set required) | Single-document ops + compensating jobs | Prevents partial writes across `orders`, `product_variants`, `payments`, and `inventory_transactions`. Requires Atlas or local replica set |
| Background jobs | In-process scheduled runner with DB-based atomic locks (e.g. `node-cron` + conditional update) | Dedicated Redis/BullMQ queue | Avoids adding Redis infrastructure before needed. Trade-off: if running multiple API instances, jobs must be idempotent and claim work atomically (covered in `ORDER_LIFECYCLE.md`) |
| Image upload | Backend-validated upload or signed direct-to-Cloudinary upload | Unsigned client upload | Unsigned uploads expose the account to abuse. Backend-mediated upload (via Multer memory storage with strict MIME/size checks) is simplest and safest for an admin-only workflow |
| Validation | Zod (or Joi) schema validation middleware | Manual `if` checks in controllers | Centralized, declarative validation with strict stripping of unknown fields |
| Logging | Pino (or Winston) structured JSON logger | `console.log` | Request IDs, log levels, redaction of secrets/tokens/PII, cloud-ready |

---

## 6. Deployment & Infrastructure Topology (Target)

No specific cloud vendor is locked in (keeping architecture reversible):

- **Customer Storefront & Admin Dashboard:** Static hosting / CDN (e.g., Vercel, Netlify, Cloudflare Pages, or Nginx). Served over HTTPS with strict cache headers for hashed assets and `no-cache` for `index.html`.
- **Backend API:** Containerized or managed Node.js runtime (e.g., Render, Railway, Fly.io, AWS ECS/EC2). Stateless HTTP server with `/health` (liveness) and `/ready` (DB connectivity) probes.
- **Database:** MongoDB Atlas (M0/M2+ replica set — **mandatory** because MongoDB transactions require a replica set). Automated daily backups and point-in-time recovery in production.
- **Payments:** Razorpay Test Mode in staging, Live Mode in production with separate keys and webhook secrets.
- **Media:** Cloudinary with separate folders or environments (`dev/`, `staging/`, `prod/`).

### Environment Separation
- `development` — local replica set or Atlas dev cluster, Razorpay test keys, local tunneling (or CLI) for webhook testing.
- `staging` — production-like cloud deployment, Razorpay test mode, realistic seed data.
- `production` — locked-down CORS, live Razorpay keys, strict logging, monitoring/alerting, backups.

---

## 7. Unresolved Business Decisions (Remaining after Phase 0.1)

Most Phase 0 decisions have been finalized in [PHASE_0_1_DECISIONS.md](file:///d:/rup/docs/PHASE_0_1_DECISIONS.md). The following still require shop-owner/accountant confirmation before production launch:

1. **Tax / GST Accounting Rules:** Are displayed prices tax-inclusive or tax-exclusive? What invoice breakdown (GST %, CGST/SGST, HSN codes, GSTIN) is legally required?
2. **Paid Order Customer Cancellation Cutoff:** Should customers be able to submit a cancellation *request* online for paid `CONFIRMED`/`PACKING` orders (admin approves & refunds), or strictly call/visit the shop?
3. **Email Provider Selection:** Which transactional email provider/domain will be used (Resend, Brevo, AWS SES, or shop SMTP)?
4. **Pickup PIN Enforcement:** Must `staff` enter a short pickup PIN to mark an order `COLLECTED`, or is `orderNumber` + name/phone verification sufficient?
5. **Guest Pay-at-Store Cap:** Maximum concurrent unpaid `PAY_AT_STORE` reservations per phone/email (recommended default: 2).

---

## 8. Architectural Risks & Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| MongoDB standalone instance used in dev/prod | Transactions fail at runtime | Document replica set requirement in setup; fail fast on startup in production if topology lacks transactions |
| Overselling under concurrent checkouts | Customer charged for out-of-stock item | Atomic conditional `findOneAndUpdate` inside transaction checking `stockQuantity - reservedQuantity >= qty` |
| Webhook/frontend race or duplicate delivery | Double deduction or stuck `PENDING` order | `webhook_events` unique constraint on Razorpay event ID + idempotent state machine in `payments.service` |
| Customer pays **after** reservation expired | Money captured without reserved stock | On late capture: attempt atomic check & commit if variant stock still available; otherwise record `CAPTURED`, set `paymentStatus: 'REFUND_PENDING'` + `needsManualReview: true`, and alert admin |
| Cron expiry job runs twice across replicas | Duplicate stock release | Atomic conditional order update (`orderStatus: { $ne: 'COLLECTED' }`, `reservationStatus: 'RESERVED'`, `reservationExpiresAt <= now` → `EXPIRED`) inside transaction so only one runner wins |
| Price or variant edited mid-checkout | Charge mismatch or corrupted history | Server recomputes total from current `product_variants.pricePaise` at checkout creation; stores immutable `items[]` snapshot in order |
| Admin accidentally exposes secrets or deletes history | Financial/audit loss | No hard deletes on products/variants/users referenced by orders (use `isArchived`/`isActive`); immutable `inventory_transactions` ledger |
