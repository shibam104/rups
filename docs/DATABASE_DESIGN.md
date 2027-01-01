# Database Design — MongoDB & Mongoose

> **Phase 0 Deliverable** — Schema, relationship, indexing, and transaction boundary design.  
> **Engine:** MongoDB (Replica Set required for multi-document transactions) with Mongoose ODM.  
> **Monetary Convention:** All currency values are stored as **integers in paise** (₹1.00 = `100` paise).  
> **Timestamps:** Every collection uses `{ timestamps: true }` (`createdAt`, `updatedAt` in UTC).

---

## 1. Authoritative Collection Inventory (14 Collections)

| # | Collection | Owning Module | Purpose |
| --- | --- | --- | --- |
| 1 | `users` | `users` | Customer, staff, and admin accounts |
| 2 | `refresh_tokens` | `auth` | Hashed rotating refresh tokens & reuse-detection families |
| 3 | `categories` | `categories` | Product category taxonomy (optional `parentId`) |
| 4 | `brands` | `brands` | Cosmetics brands & logos |
| 5 | `products` | `products` | Parent catalog metadata (**no** pricing or stock counters) |
| 6 | `product_variants` | `products` | Sellable SKUs owning `pricePaise`, `mrpPaise`, `stockQuantity`, `reservedQuantity`, `lowStockThreshold` |
| 7 | `carts` | `cart` | Persistent authenticated customer carts (`variantId` + qty only) |
| 8 | `orders` | `orders` | Immutable order snapshots, tax snapshot, 3 status fields, idempotency scope/key, guest token hash |
| 9 | `payments` | `payments` | Payment attempts, Razorpay/store settlements, refund request & status tracking |
| 10 | `inventory_transactions` | `inventory` | Append-only variant inventory audit ledger |
| 11 | `webhook_events` | `payments` | Lease-based, crash-safe webhook idempotency & retry log |
| 12 | `counters` | `orders` | Atomic sequence generator for human-readable `orderNumber` |
| 13 | `store_settings` | `settings` | Singleton runtime config (reservation TTLs, tax mode, guest pickup cap) |
| 14 | `media_assets` | `media` | Managed Cloudinary asset registry (`AVAILABLE` / `DELETING` + fenced `deleteToken`) |

---

## 2. Entity Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ REFRESH_TOKENS : has
    USERS ||--o| CARTS : owns
    USERS ||--o{ ORDERS : places

    CATEGORIES ||--o{ CATEGORIES : parent_of
    CATEGORIES ||--o{ PRODUCTS : classifies
    BRANDS ||--o{ PRODUCTS : manufactures
    PRODUCTS ||--|{ PRODUCT_VARIANTS : has

    PRODUCT_VARIANTS ||--o{ INVENTORY_TRANSACTIONS : tracks
    PRODUCT_VARIANTS ||--o{ CARTS : referenced_by

    ORDERS ||--o{ PAYMENTS : settled_by
    ORDERS ||--o{ INVENTORY_TRANSACTIONS : triggers
    PAYMENTS ||--o{ WEBHOOK_EVENTS : updated_by

    USERS {
        ObjectId _id PK
        string name
        string email UK
        string phone
        string passwordHash
        string role "customer|staff|admin"
        boolean isActive
    }
    REFRESH_TOKENS {
        ObjectId _id PK
        ObjectId userId FK
        string tokenHash UK
        date expiresAt
        date revokedAt
    }
    CATEGORIES {
        ObjectId _id PK
        string name
        string slug UK
        ObjectId parentId FK
        boolean isActive
    }
    BRANDS {
        ObjectId _id PK
        string name
        string slug UK
        object logo
        boolean isActive
    }
    PRODUCTS {
        ObjectId _id PK
        string name
        string slug UK
        ObjectId categoryId FK
        ObjectId brandId FK
        boolean hasVariants
        array optionNames
        ObjectId defaultVariantId
        string taxClass
        boolean isActive
        boolean isArchived
    }
    PRODUCT_VARIANTS {
        ObjectId _id PK
        ObjectId productId FK
        string sku UK
        string label
        object optionValues
        int pricePaise
        int mrpPaise
        int stockQuantity
        int reservedQuantity
        int lowStockThreshold
        boolean isActive
        boolean isArchived
    }
    CARTS {
        ObjectId _id PK
        ObjectId userId FK_UK
        array items "variantId+qty"
    }
    ORDERS {
        ObjectId _id PK
        string orderNumber UK
        ObjectId userId FK "nullable for guest"
        boolean isGuestOrder
        string guestAccessTokenHash UK
        array items_snapshot "variantId+sku+price"
        object taxSnapshot
        int totalPaise
        string paymentMethod
        string orderStatus
        string paymentStatus
        string reservationStatus
        date reservationExpiresAt
        string pickupCodeHash
        int version
    }
    PAYMENTS {
        ObjectId _id PK
        ObjectId orderId FK
        string provider "RAZORPAY|STORE"
        string method "CASH|UPI|CARD|ONLINE"
        int amountPaise
        string status
        string razorpayOrderId
        string razorpayPaymentId
        ObjectId recordedBy FK
    }
    INVENTORY_TRANSACTIONS {
        ObjectId _id PK
        ObjectId productId FK
        ObjectId variantId FK
        ObjectId orderId FK
        string type
        int stockDelta
        int reservedDelta
        int stockAfter
        int reservedAfter
        string reason
        ObjectId performedBy FK
    }
    WEBHOOK_EVENTS {
        ObjectId _id PK
        string provider
        string eventId UK
        string eventType
        string processingStatus
    }
    STORE_SETTINGS {
        string _id PK "singleton"
        int onlineReservationTtlMinutes
        int pickupReservationTtlHours
        string taxMode "NONE|INCLUSIVE|EXCLUSIVE"
        int defaultTaxRateBps
        int maxActiveGuestPickupOrders
    }
```

---

## 2. Collection Specifications

### 2.1 `users`
Stores both customers and administrators.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `name` | `String` | Required, trimmed, max 100 chars |
| `email` | `String` | Required, unique, lowercase, trimmed |
| `phone` | `String` | Optional/required depending on pickup contact policy; normalized E.164 or 10-digit Indian format |
| `passwordHash` | `String` | Required, `select: false` in Mongoose schema |
| `role` | `String` | Enum: `['customer', 'staff', 'admin']` (default `'customer'`) |
| `isActive` | `Boolean` | Default `true` (allows disabling compromised/abusive accounts without breaking order history) |
| `lastLoginAt` | `Date` | Optional |
| `createdAt` / `updatedAt` | `Date` | Managed by Mongoose |

**Indexes:**
- `{ email: 1 }` — `unique: true`
- `{ phone: 1 }` — sparse index if optional
- `{ role: 1, isActive: 1 }`

---

### 2.2 `refresh_tokens`
Supports refresh token rotation, logout revocation, and reuse detection.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `userId` | `ObjectId` | Ref `users`, required |
| `tokenHash` | `String` | SHA-256 hash of opaque/JWT refresh token, unique |
| `familyId` | `String` | Token family ID for detecting refresh token replay attacks |
| `userAgent` | `String` | Optional audit metadata |
| `ipAddress` | `String` | Optional audit metadata |
| `expiresAt` | `Date` | Required |
| `revokedAt` | `Date` | Default `null` |
| `replacedByHash` | `String` | Default `null` |

**Indexes:**
- `{ tokenHash: 1 }` — `unique: true`
- `{ userId: 1, revokedAt: 1 }`
- `{ expiresAt: 1 }` — TTL index (`expireAfterSeconds: 0`) for automatic cleanup after expiry

---

### 2.3 `categories`
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `name` | `String` | Required, trimmed, max 80 chars |
| `slug` | `String` | Required, unique, lowercase kebab-case |
| `description` | `String` | Optional, max 500 chars |
| `parentId` | `ObjectId` | Ref `categories`, default `null` (allows optional subcategories like Skincare → Serums) |
| `image` | `Object` | `{ url: String, publicId: String }` (optional) |
| `sortOrder` | `Number` | Default `0` |
| `isActive` | `Boolean` | Default `true` |

**Indexes:**
- `{ slug: 1 }` — `unique: true`
- `{ parentId: 1, isActive: 1, sortOrder: 1 }`

---

### 2.4 `brands`
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `name` | `String` | Required, trimmed, max 80 chars |
| `slug` | `String` | Required, unique, lowercase |
| `description` | `String` | Optional |
| `logo` | `Object` | `{ url: String, publicId: String }` (optional) |
| `isActive` | `Boolean` | Default `true` |

**Indexes:**
- `{ slug: 1 }` — `unique: true`
- `{ name: 1 }` — unique with case-insensitive collation
- `{ isActive: 1 }`

---

### 2.5 `products` (Parent Catalog Entity)
Groups shared catalog information. **Every sellable item** (even single-option products) has at least one child document in `product_variants`.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `name` | `String` | Required, trimmed, max 160 chars |
| `slug` | `String` | Required, unique, lowercase |
| `description` | `String` | Required, max 4000 chars |
| `categoryId` | `ObjectId` | Ref `categories`, required |
| `brandId` | `ObjectId` | Ref `brands`, required |
| `hasVariants` | `Boolean` | Default `false` (`true` when shoppers select shade/size/pack) |
| `optionNames` | `Array<String>` | e.g., `['Shade']` or `['Size']` or `['Shade', 'Size']` |
| `defaultVariantId` | `ObjectId` | Ref `product_variants` (primary variant shown in listings) |
| `images` | `Array` | `[{ url: String, publicId: String, alt: String, isPrimary: Boolean, sortOrder: Number }]` (parent gallery / fallback) |
| `attributes` | `Object` | Shared cosmetics metadata (e.g., `skinType`, `finish`, `ingredients`, `howToUse`) |
| `taxClass` | `String` | Optional, default `'DEFAULT'` (supports future per-product tax rates) |
| `isActive` | `Boolean` | Default `true` (controls storefront visibility; requires ≥1 active variant) |
| `isArchived` | `Boolean` | Default `false` (soft-delete; never hard-delete products referenced by orders) |

**Indexes:**
- `{ slug: 1 }` — `unique: true`
- `{ categoryId: 1, isActive: 1, isArchived: 1 }`
- `{ brandId: 1, isActive: 1, isArchived: 1 }`
- `{ isActive: 1, isArchived: 1, createdAt: -1 }`
- Text index `{ name: 'text', description: 'text', 'attributes.ingredients': 'text' }`

---

### 2.5.1 `product_variants` (Sellable SKUs & Live Inventory)
Every sellable shade, size, pack quantity, or standalone product lives here. Cart, checkout, inventory reservation, and the audit ledger **uniformly target `variantId`**.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK (`variantId`) |
| `productId` | `ObjectId` | Ref `products`, required |
| `sku` | `String` | Required, unique, uppercase |
| `label` | `String` | Display label, e.g., `'Ruby Red / 4g'` or `'Default'` |
| `optionValues` | `Object` | Structured map, e.g., `{ shade: 'Ruby Red', size: '4g' }` |
| `swatchHex` | `String` | Optional color swatch hex for lipstick/foundation shades |
| `pricePaise` | `Number` | Integer, required, `min: 1` (selling price) |
| `mrpPaise` | `Number` | Integer, optional, `>= pricePaise` |
| `images` | `Array` | Optional variant-specific images; falls back to parent `products.images` |
| `stockQuantity` | `Number` | Integer, required, `min: 0` — physical on-hand stock |
| `reservedQuantity` | `Number` | Integer, required, `min: 0` — stock currently held by active orders |
| `lowStockThreshold` | `Number` | Integer, default `5`, `min: 0` — configurable per variant |
| `isActive` | `Boolean` | Default `true` |
| `isArchived` | `Boolean` | Default `false` |

**Derived Invariant (Never stored redundantly):**
- `availableQuantity = stockQuantity - reservedQuantity`
- Must always satisfy: `0 <= reservedQuantity <= stockQuantity`.

**Indexes:**
- `{ sku: 1 }` — `unique: true`
- `{ productId: 1, isActive: 1, isArchived: 1, pricePaise: 1 }`
- `{ isActive: 1, isArchived: 1, pricePaise: 1 }`
- `{ stockQuantity: 1, reservedQuantity: 1, lowStockThreshold: 1 }` (low-stock dashboard)

> **Why uniform variants (no flat-product special case)?** Single-item products simply have 1 variant (`hasVariants: false`, `label: 'Default'`). Checkout, reservation, and ledger logic never branch on "is this a product or a variant?" — eliminating an entire class of bugs.

---

### 2.6 `carts`
Persistent cart per authenticated customer. **Prices are intentionally NOT stored here** so stale prices can never leak into checkout.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `userId` | `ObjectId` | Ref `users`, unique |
| `items` | `Array` | `[{ productId: ObjectId, variantId: ObjectId, quantity: Number (int, min 1), addedAt: Date }]` |

**Guest Carts:** Unauthenticated shoppers keep their cart (`[{ variantId, quantity }]`) in client `localStorage`. On login, the storefront can call `POST /api/v1/cart/merge` to merge guest items into their server cart. On guest checkout, items are submitted directly and validated/priced fresh from `product_variants` inside the checkout transaction.

**Indexes:**
- `{ userId: 1 }` — `unique: true`

---

### 2.7 `orders`
Immutable commercial record with embedded product snapshots and separated status dimensions.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `orderNumber` | `String` | Human-readable unique ID, e.g. `ORD-20261230-00042` |
| `userId` | `ObjectId` | Ref `users`, nullable (`null` for guest checkout) |
| `isGuestOrder` | `Boolean` | Default `false` (`true` for guest checkout) |
| `guestAccessTokenHash` | `String` | Unique sparse SHA-256 hash of 256-bit random token issued to guest orders (never expose plaintext after creation/email) |
| `guestAccessExpiresAt` | `Date` | Optional expiry for guest order tracking link (e.g., 90 days after creation) |
| `customerSnapshot` | `Object` | `{ name: String, email: String, phone: String }` (required for both registered and guest orders) |
| `items` | `Array` | Embedded **product & variant snapshots** (see below) |
| `subtotalPaise` | `Number` | Integer, server-computed sum of `lineTotalPaise` |
| `taxPaise` | `Number` | Integer, default `0` (computed per `store_settings.taxMode`) |
| `taxSnapshot` | `Object` | `{ mode: 'NONE'|'INCLUSIVE'|'EXCLUSIVE', label: String, rateBps: Number, taxablePaise: Number, taxPaise: Number }` — preserves exact tax basis applied |
| `discountPaise` | `Number` | Integer, default `0` (reserved for future; v1 always `0`) |
| `totalPaise` | `Number` | Integer, server-computed final payable amount |
| `paymentMethod` | `String` | Enum: `['RAZORPAY', 'PAY_AT_STORE']` |
| `orderStatus` | `String` | See `ORDER_LIFECYCLE.md` |
| `paymentStatus` | `String` | See `ORDER_LIFECYCLE.md` |
| `reservationStatus` | `String` | Enum: `['RESERVED', 'COMMITTED', 'RELEASED', 'EXPIRED']` (every order reserves stock atomically on creation; no dead `'NONE'` state) |
| `reservationExpiresAt` | `Date` | Required when `reservationStatus === 'RESERVED'` |
| `pickupCodeHash` | `String` | Optional SHA-256 hash of short pickup PIN (or display token) for in-store verification |
| `pickupNotes` | `String` | Optional customer note (e.g., preferred pickup time) |
| `cancelledReason` | `String` | Optional |
| `cancelledBy` | `String` | Enum: `['CUSTOMER', 'GUEST', 'ADMIN', 'SYSTEM', null]` |
| `readyForPickupAt` | `Date` | Set when order marked ready |
| `collectedAt` | `Date` | Set when handed to customer in-store |
| `completedBy` | `ObjectId` | Ref `users` (staff or admin who verified and completed pickup) |
| `needsManualReview` | `Boolean` | Default `false` (flags edge cases like late payment after expiry, amount mismatch, or ambiguous refund) |
| `idempotencyScope` | `String` | Scopes checkout idempotency key: `user:<userId>` for authenticated customers, or `guest:<sha256(email|phone)>` for guests. Required when `idempotencyKey` is provided |
| `idempotencyKey` | `String` | Optional client-sent checkout key (UUID) preventing duplicate orders on double-submit/retry |
| `idempotencyRequestHash` | `String` | SHA-256 hash of canonical checkout payload (sorted `variantId`/`qty`, `paymentMethod`, normalized contact). Detects key reuse with a different payload |
| `version` | `Number` | Integer optimistic concurrency marker / `__v` |

**Embedded `items[]` Product & Variant Snapshot:**
```json
{
  "productId": "ObjectId",
  "variantId": "ObjectId",
  "sku": "LPK-MAT-RUBY-001",
  "name": "Velvet Matte Lipstick",
  "variantLabel": "Ruby Red / 4g",
  "optionValues": { "shade": "Ruby Red", "size": "4g" },
  "brandName": "Brand X",
  "categoryName": "Lips",
  "imageUrl": "https://res.cloudinary.com/...",
  "unitPricePaise": 59900,
  "quantity": 2,
  "lineTotalPaise": 119800
}
```
Why snapshot? If the admin renames the product, changes its price, replaces its image, or archives the variant tomorrow, historical orders, receipts, and sales reports remain 100% accurate.

**Indexes:**
- `{ orderNumber: 1 }` — `unique: true`
- `{ guestAccessTokenHash: 1 }` — `unique: true, sparse: true`
- `{ userId: 1, createdAt: -1 }`
- `{ isGuestOrder: 1, 'customerSnapshot.email': 1, orderStatus: 1 }` (guest pickup cap checks)
- `{ 'customerSnapshot.phone': 1, orderStatus: 1 }` (pickup anti-abuse checks)
- `{ orderStatus: 1, createdAt: -1 }`
- `{ paymentStatus: 1, createdAt: -1 }`
- `{ reservationStatus: 1, reservationExpiresAt: 1 }` (critical for fast expiry sweep job)
- `{ idempotencyScope: 1, idempotencyKey: 1 }` — `unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } }` (true per-user / per-guest scoping; avoids global collision between different shoppers)

---

### 2.8 `payments`
A separate collection (1-to-many with `orders`) so retries, failed attempts, offline store collection, and refunds all have an accurate audit trail.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `orderId` | `ObjectId` | Ref `orders`, required |
| `provider` | `String` | Enum: `['RAZORPAY', 'STORE']` |
| `method` | `String` | For `STORE`: enum `['CASH', 'UPI', 'CARD']`. For `RAZORPAY`: method returned by Razorpay (`'upi'`, `'card'`, `'netbanking'`, `'wallet'`, etc.) or `'ONLINE'` before capture |
| `amountPaise` | `Number` | Integer, `min: 1` |
| `currency` | `String` | Default `'INR'` |
| `status` | `String` | Enum: `['CREATED', 'PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUND_PENDING', 'REFUNDED']` |
| `razorpayOrderId` | `String` | Unique sparse (created by backend via Razorpay API) |
| `initiationStatus` | `String` | Enum: `['IDLE', 'INITIATING', 'CREATED', 'UNKNOWN_PENDING_RECONCILIATION', 'FAILED']`, default `'IDLE'` |
| `initiationLeaseToken` | `String` | Fencing UUID for concurrent `create-order` protection (`null` when not initiating) |
| `initiationLeaseExpiresAt` | `Date` | Lease expiry (`null` when not initiating) |
| `initiationAttemptCount` | `Number` | Default `0` |
| `initiationLastError` | `String` | Truncated safe diagnostic summary (no secrets) |
| `orphanProviderOrderIds` | `Array<String>` | Preserves any provider order ID created after lease loss or in-flight expiry for reconciliation |
| `orphanPaymentDetails` | `Array<Object>` | Embedded independent orphan payment & refund lifecycle entries (`razorpayOrderId`, `razorpayPaymentId`, `amountPaise`, `currency`, `method`, `status`, `refundStatus`, `refundIdempotencyKey`, `razorpayRefundId`, `refundRequestedAt`, `refundRequestedBy`, `refundReason`, `refundAttemptCount`, `refundLastCheckedAt`, `refundProcessedAt`, `refundFailureReason`, `capturedAt`, `recordedAt`). Avoids a 15th collection / competing source of truth because orders rarely carry more than 1–2 orphan entries, and positional `$elemMatch` updates serialize concurrent transitions cleanly. `refundStatus` enum: `['NONE', 'PENDING_REVIEW', 'REQUESTED', 'PROCESSING', 'PROCESSED', 'FAILED', 'UNKNOWN_PENDING_RECONCILIATION']` |
| `reconciliationLastCheckedAt` | `Date` | Last time `reconcilePayments.job.js` queried Razorpay for ambiguous initiation or orphan orders |
| `authorizedAt` | `Date` | Timestamp when `payment.authorized` webhook was recorded (does not mark order `PAID` or commit stock) |
| `razorpayPaymentId` | `String` | Unique sparse (populated via webhook/verification) |
| `razorpayRefundId` | `String` | Unique sparse (populated once Razorpay creates refund) |
| `refundStatus` | `String` | Enum: `['NONE', 'REQUESTED', 'PROCESSING', 'PROCESSED', 'FAILED', 'UNKNOWN_PENDING_RECONCILIATION']`, default `'NONE'` |
| `refundIdempotencyKey` | `String` | Unique sparse **local** request lock & provider **correlation marker** (passed in Razorpay `notes`/`receipt`). Prevents concurrent local duplicates; **not** assumed to be a hard provider-side idempotency guarantee |
| `refundRequestedAt` | `Date` | Timestamp when admin requested refund |
| `refundRequestedBy` | `ObjectId` | Ref `users` (admin only) |
| `refundReason` | `String` | Mandatory admin reason for refund |
| `refundAttemptCount` | `Number` | Default `0` |
| `refundLastCheckedAt` | `Date` | Last time reconciliation queried Razorpay for this refund |
| `refundProcessedAt` | `Date` | Set when confirmed via `refund.processed` webhook or reconciliation |
| `refundFailureReason` | `String` | Optional |
| `failureCode` | `String` | Optional |
| `failureDescription` | `String` | Optional |
| `capturedAt` | `Date` | Timestamp of confirmed capture/store collection |
| `recordedBy` | `ObjectId` | Ref `users` (for `STORE` payments recorded by staff or admin) |

**Indexes:**
- `{ orderId: 1, createdAt: -1 }`
- `{ razorpayOrderId: 1 }` — `unique: true, sparse: true`
- `{ razorpayPaymentId: 1 }` — `unique: true, sparse: true`
- `{ razorpayRefundId: 1 }` — `unique: true, sparse: true`
- `{ refundIdempotencyKey: 1 }` — `unique: true, sparse: true`
- `{ status: 1, createdAt: -1 }`
- `{ refundStatus: 1, updatedAt: 1 }` (refund reconciliation sweep)
- `{ 'orphanPaymentDetails.razorpayRefundId': 1 }` — `unique: true, sparse: true`
- `{ 'orphanPaymentDetails.refundIdempotencyKey': 1 }` — `unique: true, sparse: true`
- `{ 'orphanPaymentDetails.refundStatus': 1, updatedAt: 1 }` (orphan refund reconciliation sweep)

---

### 2.9 `inventory_transactions` (Append-Only Ledger)
Immutable audit log of **every** stock and reservation change. Documents are never updated or deleted.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `productId` | `ObjectId` | Ref `products`, required (denormalized for parent-product history queries) |
| `variantId` | `ObjectId` | Ref `product_variants`, required |
| `orderId` | `ObjectId` | Ref `orders`, nullable (populated for order-driven changes) |
| `type` | `String` | Enum: `['RESERVE', 'RELEASE', 'EXPIRE_RELEASE', 'COMMIT_SALE', 'RESTOCK', 'ADJUST_IN', 'ADJUST_OUT', 'RETURN_RESTOCK', 'INITIAL_STOCK']` |
| `stockDelta` | `Number` | Signed integer (`0`, positive, or negative) |
| `reservedDelta` | `Number` | Signed integer (`0`, positive, or negative) |
| `stockAfter` | `Number` | Resulting `product_variants.stockQuantity` inside the same transaction |
| `reservedAfter` | `Number` | Resulting `product_variants.reservedQuantity` inside the same transaction |
| `reason` | `String` | Human-readable context / admin note |
| `performedBy` | `ObjectId` | Ref `users`, nullable (`null` when system/webhook) |
| `createdAt` | `Date` | Immutable timestamp |

**Indexes:**
- `{ variantId: 1, createdAt: -1 }`
- `{ productId: 1, createdAt: -1 }`
- `{ orderId: 1, type: 1 }`
- `{ type: 1, createdAt: -1 }`

---

### 2.10 `webhook_events` (Crash-Safe Idempotency & Retry Log)
Guarantees every Razorpay webhook delivery is processed safely even under duplicates, concurrency, or process crashes.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `provider` | `String` | Default `'RAZORPAY'` |
| `eventId` | `String` | Unique event identifier from required Razorpay header `x-razorpay-event-id` |
| `eventType` | `String` | e.g., `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.processed` |
| `razorpayOrderId` | `String` | Indexed for debugging/reconciliation |
| `razorpayPaymentId` | `String` | Indexed for debugging/reconciliation |
| `razorpayRefundId` | `String` | Indexed sparse for refund reconciliation |
| `payloadSummary` | `Mixed` | Minimal sanitized subset of webhook fields needed for processing, retries, and audit (no secrets, raw headers, or card/bank PII) |
| `processingStatus` | `String` | Enum: `['RECEIVED', 'PROCESSING', 'PROCESSED', 'IGNORED', 'RETRYABLE_FAILED', 'DEAD_LETTER']`, default `'RECEIVED'` |
| `attemptCount` | `Number` | Integer, default `0` (set to `1` on live insert, incremented on reclaim/retry) |
| `leaseToken` | `String` | Unique random fencing token (`crypto.randomUUID()`) generated **on every claim/reclaim**. Required to match on every completion or failure update |
| `lockedAt` | `Date` | Timestamp when current worker claimed the event |
| `leaseExpiresAt` | `Date` | Lock lease expiry (`lockedAt + 60s`). Allows recovery if a worker crashes mid-flight |
| `nextRetryAt` | `Date` | Backoff timestamp for `RETRYABLE_FAILED` events |
| `lastError` | `String` | Optional truncated error/outcome message (max 500 chars) for debugging |
| `processedAt` | `Date` | Set when `PROCESSED` or `IGNORED` |
| `createdAt` / `updatedAt` | `Date` | Managed by Mongoose |

**Indexes:**
- `{ provider: 1, eventId: 1 }` — `unique: true`
- `{ processingStatus: 1, leaseExpiresAt: 1 }` (stale `PROCESSING` recovery sweep)
- `{ processingStatus: 1, nextRetryAt: 1 }` (due `RETRYABLE_FAILED` sweep)
- `{ razorpayOrderId: 1 }`
- `{ razorpayRefundId: 1 }` — sparse

> **Note:** Store only sanitized metadata / minimal payload needed for reconciliation rather than dumping unbounded sensitive payment payloads forever.

---

### 2.11 `counters` (Atomic Sequence Generator)
Used for generating gap-tolerant, human-readable sequential order numbers (`ORD-YYYYMMDD-00001`).
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `String` | e.g., `'order_20261230'` |
| `seq` | `Number` | Incremented atomically with `$inc: { seq: 1 }` |

---

### 2.12 `store_settings` (Singleton Runtime Configuration)
Seeded from environment variable defaults; editable only by `admin`. Avoids hardcoding TTLs or tax assumptions.
| Field | Type | Default / Notes |
| --- | --- | --- |
| `_id` | `String` | `'default'` (singleton) |
| `onlineReservationTtlMinutes` | `Number` | Default `15` (integer, min 5, max 120) |
| `pickupReservationTtlHours` | `Number` | Default `24` (integer, min 1, max 168) |
| `taxMode` | `String` | Enum: `['NONE', 'INCLUSIVE', 'EXCLUSIVE']`, default `'NONE'` (pending CA confirmation) |
| `taxLabel` | `String` | Default `'Tax'` (configurable to `'GST'` later) |
| `defaultTaxRateBps` | `Number` | Basis points (e.g., `1800` = `18.00%`), default `0` |
| `maxActiveGuestPickupOrders` | `Number` | Default `2` (anti-hoarding guard per email/phone) |
| `updatedBy` | `ObjectId` | Ref `users` |

---

### 2.13 `media_assets` (Managed Cloudinary Asset Registry)
Prevents image attachment/deletion races and rejects unregistered or cross-account Cloudinary references.
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `publicId` | `String` | Unique, e.g. `dev/products/<uuid>` |
| `url` | `String` | Validated HTTPS `res.cloudinary.com` delivery URL for configured cloud name |
| `purpose` | `String` | Enum: `['products', 'categories', 'brands']` |
| `environment` | `String` | Enum: `['dev', 'staging', 'prod']` |
| `format` | `String` | Enum: `['jpeg', 'png', 'webp']` |
| `width` | `Number` | Positive integer (decoded by `sharp`) |
| `height` | `Number` | Positive integer (decoded by `sharp`) |
| `bytes` | `Number` | Positive integer |
| `status` | `String` | Enum: `['AVAILABLE', 'DELETING']`, default `'AVAILABLE'` |
| `deleteToken` | `String` | Fencing token set during deletion claim (`null` when `AVAILABLE`) |
| `deleteClaimedAt` | `Date` | Timestamp of active/last deletion claim (`null` when `AVAILABLE`) |
| `deleteLeaseExpiresAt` | `Date` | Lease expiry for stale-deletion recovery (`null` when `AVAILABLE` or released for backoff) |
| `deleteAttemptCount` | `Number` | Non-negative integer count of recovery attempts (default `0`) |
| `deleteNextRetryAt` | `Date` | Earliest retry timestamp after ambiguous failure (`null` when none) |
| `deleteLastErrorCode` | `String` | Safe error/review code (max 80 chars, nullable) |
| `deleteLastErrorMessage` | `String` | Sanitized error summary (max 300 chars, nullable) |
| `deleteLastOutcomeAmbiguous` | `Boolean` | Default `false`; prevents restoring `AVAILABLE` if remote delete may have succeeded |
| `deleteNeedsManualReview` | `Boolean` | Default `false`; `true` on retry exhaustion, definite failure, or ambiguous-with-reference |

**Indexes:**
- `{ publicId: 1 }` — `unique: true`
- `{ status: 1, updatedAt: 1 }`
- `{ environment: 1, purpose: 1, createdAt: -1 }`
- `{ environment: 1, createdAt: -1, _id: -1 }`
- `{ environment: 1, status: 1, createdAt: -1, _id: -1 }`
- `{ environment: 1, purpose: 1, status: 1, createdAt: -1, _id: -1 }`
- `{ status: 1, deleteNeedsManualReview: 1, deleteLeaseExpiresAt: 1, deleteNextRetryAt: 1 }`

---

### 2.15 `rate_limit_entries` (Shared Rate-Limit State)
Shared MongoDB fixed-window counters for `express-rate-limit` (`MongoRateLimitStore`), registered as the 16th model in `server/src/config/indexes.js`.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `key` | `String` | Unique hashed bucket key (`<prefix>:<sha256_32hex>`); no raw client IPs stored |
| `hits` | `Number` | Non-negative integer hit count within the current window |
| `resetAt` | `Date` | Authoritative window reset timestamp checked atomically on increment |
| `expiresAt` | `Date` | Mirrors `resetAt` for MongoDB TTL cleanup |

**Indexes:**
- `{ key: 1 }` — `unique: true`
- `{ expiresAt: 1 }` — TTL (`expireAfterSeconds: 0`)

---

### 2.14 `notifications` (Transactional Email Outbox)
Dedicated outbound email outbox collection (chosen over embedding in `orders` or overloading inbound `webhook_events`) so email records commit **atomically** with order/payment/refund state changes, keep unbounded retry history off `orders`, and support clean worker polling indexes.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | PK |
| `idempotencyKey` | `String` | Unique deterministic key (e.g., `order:<orderId>:PAYMENT_SUCCEEDED:<razorpayPaymentId>`) |
| `eventType` | `String` | Enum: `['ORDER_CONFIRMED_ONLINE', 'ORDER_CONFIRMED_PAY_AT_STORE', 'PAYMENT_SUCCEEDED', 'PAYMENT_FAILED', 'ORDER_CANCELLED', 'ORDER_READY_FOR_PICKUP', 'ORDER_COLLECTED', 'REFUND_INITIATED', 'REFUND_COMPLETED', 'REFUND_FAILED']` |
| `recipientEmail` | `String` | Validated, lowercased recipient email from authoritative order snapshot |
| `userId` | `ObjectId` | Ref `users`, nullable (`null` for guest orders) |
| `orderId` | `ObjectId` | Ref `orders`, required |
| `paymentRef` / `refundRef` | `String` | Non-secret correlation IDs (nullable) |
| `isOrphanRefund` | `Boolean` | Default `false` (distinguishes duplicate-payment orphan refunds) |
| `templateData` | `Mixed` | Sanitized server-derived display context (no guest tokens, secrets, or raw provider payloads) |
| `status` | `String` | Enum: `['PENDING', 'PROCESSING', 'SENT', 'RETRY_PENDING', 'FAILED', 'CANCELLED']`, default `'PENDING'` |
| `attemptCount` / `maxAttempts` | `Number` | Integer counters (`maxAttempts` from `EMAIL_MAX_ATTEMPTS`, default `5`) |
| `nextRetryAt` | `Date` | Backoff + jitter schedule for `RETRY_PENDING` |
| `leaseToken` / `lockedAt` / `leaseExpiresAt` | `String` / `Date` | Unique UUID fencing token + `60s` claim lease |
| `lastErrorCode` / `lastErrorMessage` | `String` | Truncated safe failure summary (no secrets/email bodies) |
| `lastOutcomeAmbiguous` | `Boolean` | `true` on timeout/5xx/network error where provider may have accepted the email |
| `provider` / `providerMessageId` / `sentAt` | `String` / `Date` | Delivery metadata (`provider` default `'resend'`) |

**Indexes:**
- `{ idempotencyKey: 1 }` — `unique: true`
- `{ status: 1, nextRetryAt: 1 }`
- `{ status: 1, leaseExpiresAt: 1 }`
- `{ orderId: 1, createdAt: -1 }`

---

## 3. MongoDB Transaction Boundaries

Every operation that mutates more than one collection **or** depends on consistent read-then-write stock checks executes inside a `mongoose.startSession()` → `session.withTransaction(...)`:

| Operation | Collections Touched in Transaction |
| --- | --- |
| Create order (Razorpay or Pay-at-Store, registered or guest) | `product_variants` (atomic reserve, sorted by `variantId`), `orders` (insert), `inventory_transactions` (insert `RESERVE`), `payments` (insert initial record), `carts` (clear if registered user), `notifications` (upsert `$setOnInsert`) |
| Confirm Razorpay payment (webhook / reconciled verify) | `webhook_events` (update status), `payments` (mark `CAPTURED`), `orders` (update `paymentStatus`, `orderStatus`, `reservationStatus`), `product_variants` (decrement both `stockQuantity` and `reservedQuantity` = commit sale), `inventory_transactions` (insert `COMMIT_SALE`), `notifications` (upsert `$setOnInsert`) |
| Expire unpaid reservation (cron job) | `orders` (conditional update to `EXPIRED`, guarding `orderStatus !== 'COLLECTED'`), `product_variants` (decrement `reservedQuantity`), `inventory_transactions` (insert `EXPIRE_RELEASE`), `payments` (mark stale `PENDING` as `FAILED` if appropriate) |
| Cancel reserved order | `orders` (conditional update to `CANCELLED`, guarding `orderStatus !== 'COLLECTED'`), `product_variants` (decrement `reservedQuantity`), `inventory_transactions` (insert `RELEASE`), `payments` (update status if needed), `notifications` (upsert `$setOnInsert`) |
| Mark order ready for pickup | `orders` (update `orderStatus: READY_FOR_PICKUP`, `readyForPickupAt`), `notifications` (upsert `$setOnInsert`) |
| Complete Pay-at-Store pickup & collect payment | `orders` (update `orderStatus: COLLECTED`, `paymentStatus: PAID`, `reservationStatus: COMMITTED`), `payments` (insert/update `CAPTURED` with `CASH`/`UPI`/`CARD`), `product_variants` (decrement `stockQuantity` & `reservedQuantity`), `inventory_transactions` (insert `COMMIT_SALE`), `notifications` (upsert `$setOnInsert`) |
| Refund initiation / completion / definitive failure | `payments` (update accepted or orphan refund state), `orders` (when applicable), `notifications` (upsert `$setOnInsert`; never `REFUND_FAILED` on ambiguous timeout/5xx) |
| Admin manual stock adjustment | `product_variants` (atomic update with `$expr` guard preventing negative stock or `stock < reserved`), `inventory_transactions` (insert `RESTOCK`/`ADJUST_IN`/`ADJUST_OUT`) |

> **Important MongoDB Note:** Razorpay API calls (`razorpay.orders.create`, `razorpay.payments.refund`) are **external HTTP calls** and must **NOT** be held inside an open MongoDB transaction (locks/timeouts). Always do external API calls **outside** the transaction boundary, then persist the result atomically. For checkout, reserve stock & create the local `PENDING_PAYMENT` order first, then call Razorpay to obtain `razorpayOrderId`; if the Razorpay call fails, trigger a compensating release immediately (and the expiry job acts as a safety net).
