import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { getEnv } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { Product } from '../products/product.model.js';
import { ProductVariant } from '../products/productVariant.model.js';
import { Category } from '../categories/category.model.js';
import { Brand } from '../brands/brand.model.js';
import { Cart } from '../cart/cart.model.js';
import { StoreSetting } from '../settings/storeSetting.model.js';
import { ensureDefaultSettings } from '../settings/settings.service.js';
import {
  commitVariants,
  releaseVariants,
  reserveVariants,
} from '../inventory/inventory.service.js';
import { Payment } from '../payments/payment.model.js';
import { User } from '../users/user.model.js';
import {
  buildOrderTemplateData,
  enqueueNotification,
} from '../notifications/notification.service.js';
import { Counter, nextOrderNumber } from './counter.model.js';
import { calculateTax } from './tax.js';
import { Order } from './order.model.js';

const GUEST_TOKEN_TTL_DAYS = 90;
const ACTIVE_PICKUP_ORDER_STATUSES = Object.freeze(['CONFIRMED', 'PACKING', 'READY_FOR_PICKUP']);

function getGuestPickupGuardKeys(customerSnapshot) {
  const keys = [`guest_pickup_guard:email:${sha256(customerSnapshot.email.toLowerCase())}`];
  if (customerSnapshot.phone) {
    keys.push(`guest_pickup_guard:phone:${sha256(customerSnapshot.phone)}`);
  }
  return keys.sort();
}

async function ensureGuestPickupGuardDocs(guardKeys) {
  for (const key of guardKeys) {
    try {
      await Counter.updateOne({ _id: key }, { $setOnInsert: { seq: 0 } }, { upsert: true });
    } catch (err) {
      if (err?.code !== 11000) {
        throw err;
      }
    }
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Derives a deterministic 256-bit guest access token bound to the guest's
 * idempotency scope and key using the dedicated GUEST_TOKEN_SECRET.
 * Allows safe token recovery on identical idempotent retries without ever
 * storing plaintext tokens in MongoDB.
 */
function deriveGuestToken(idempotencyScope, idempotencyKey) {
  const env = getEnv();
  return crypto
    .createHmac('sha256', env.GUEST_TOKEN_SECRET)
    .update(`${idempotencyScope}:${idempotencyKey}`)
    .digest('hex');
}

/**
 * Verifies a derived candidate token against the stored SHA-256 hash using
 * constant-time comparison before returning it on an idempotent replay.
 */
function recoverGuestTokenIfVerified(existingOrder, idempotencyScope, idempotencyKey) {
  if (!existingOrder.isGuestOrder || !idempotencyKey || !existingOrder.guestAccessTokenHash) {
    return null;
  }
  const candidate = deriveGuestToken(idempotencyScope, idempotencyKey);
  const candidateHash = Buffer.from(sha256(candidate), 'hex');
  const storedHash = Buffer.from(existingOrder.guestAccessTokenHash, 'hex');
  if (candidateHash.length !== storedHash.length) {
    return null;
  }
  return crypto.timingSafeEqual(candidateHash, storedHash) ? candidate : null;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeItems(rawItems) {
  const merged = new Map();
  for (const item of rawItems) {
    const key = item.variantId.toString();
    merged.set(key, (merged.get(key) || 0) + item.quantity);
  }
  return [...merged.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([variantId, quantity]) => ({ variantId, quantity }));
}

function buildRequestHash({ items, paymentMethod, customerSnapshot, pickupNotes = null }) {
  const normalizedPickupNotes =
    typeof pickupNotes === 'string' ? pickupNotes.trim() : '';

  return sha256(
    JSON.stringify({
      items: items.map((i) => [i.variantId, i.quantity]),
      paymentMethod,
      name: String(customerSnapshot.name || '').trim(),
      email: customerSnapshot.email.toLowerCase(),
      phone: customerSnapshot.phone || '',
      pickupNotes: normalizedPickupNotes,
    })
  );
}

function formatOrphanPaymentDetail(op) {
  return {
    razorpayOrderId: op.razorpayOrderId,
    razorpayPaymentId: op.razorpayPaymentId,
    amountPaise: op.amountPaise,
    currency: op.currency,
    method: op.method ?? 'ONLINE',
    status: op.status,
    refundStatus: op.refundStatus ?? 'PENDING_REVIEW',
    razorpayRefundId: op.razorpayRefundId ?? null,
    refundRequestedAt: op.refundRequestedAt ?? null,
    refundRequestedBy: op.refundRequestedBy ? op.refundRequestedBy.toString() : null,
    refundReason: op.refundReason ?? null,
    refundAttemptCount: op.refundAttemptCount ?? 0,
    refundLastCheckedAt: op.refundLastCheckedAt ?? null,
    refundProcessedAt: op.refundProcessedAt ?? null,
    refundFailureReason: op.refundFailureReason ?? null,
    capturedAt: op.capturedAt ?? null,
    recordedAt: op.recordedAt ?? null,
  };
}

function formatPayment(p, { includeAdminMetadata = false } = {}) {
  const base = {
    id: p._id.toString(),
    provider: p.provider,
    method: p.method,
    amountPaise: p.amountPaise,
    currency: p.currency,
    status: p.status,
    refundStatus: p.refundStatus,
    capturedAt: p.capturedAt ?? null,
    recordedBy: p.recordedBy ? p.recordedBy.toString() : null,
    createdAt: p.createdAt,
  };

  if (!includeAdminMetadata) {
    return base;
  }

  // Admin-only operational reconciliation fields (explicitly excludes lease tokens,
  // idempotency keys, webhook signatures, and secrets).
  return {
    ...base,
    razorpayOrderId: p.razorpayOrderId ?? null,
    razorpayPaymentId: p.razorpayPaymentId ?? null,
    razorpayRefundId: p.razorpayRefundId ?? null,
    initiationStatus: p.initiationStatus ?? 'IDLE',
    initiationAttemptCount: p.initiationAttemptCount ?? 0,
    initiationLastError: p.initiationLastError ?? null,
    reconciliationLastCheckedAt: p.reconciliationLastCheckedAt ?? null,
    authorizedAt: p.authorizedAt ?? null,
    refundRequestedAt: p.refundRequestedAt ?? null,
    refundRequestedBy: p.refundRequestedBy ? p.refundRequestedBy.toString() : null,
    refundReason: p.refundReason ?? null,
    refundAttemptCount: p.refundAttemptCount ?? 0,
    refundLastCheckedAt: p.refundLastCheckedAt ?? null,
    refundProcessedAt: p.refundProcessedAt ?? null,
    refundFailureReason: p.refundFailureReason ?? null,
    failureCode: p.failureCode ?? null,
    failureDescription: p.failureDescription ?? null,
    orphanProviderOrderIds: Array.isArray(p.orphanProviderOrderIds)
      ? [...p.orphanProviderOrderIds]
      : [],
    orphanPaymentDetails: Array.isArray(p.orphanPaymentDetails)
      ? p.orphanPaymentDetails.map(formatOrphanPaymentDetail)
      : [],
  };
}

function formatOrder(
  order,
  payments = undefined,
  { includeAdminPaymentMetadata = false, omitCustomerEmail = false } = {}
) {
  const customerSnapshot = omitCustomerEmail
    ? {
        name: order.customerSnapshot?.name ?? null,
        phone: order.customerSnapshot?.phone ?? null,
      }
    : order.customerSnapshot;

  const formatted = {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    userId: order.userId ? order.userId.toString() : null,
    isGuestOrder: order.isGuestOrder,
    customerSnapshot,
    items: (order.items || []).map((item) => ({
      productId: item.productId.toString(),
      variantId: item.variantId.toString(),
      sku: item.sku,
      name: item.name,
      variantLabel: item.variantLabel,
      optionValues: item.optionValues || {},
      brandName: item.brandName,
      categoryName: item.categoryName,
      imageUrl: item.imageUrl ?? null,
      unitPricePaise: item.unitPricePaise,
      quantity: item.quantity,
      lineTotalPaise: item.lineTotalPaise,
    })),
    subtotalPaise: order.subtotalPaise,
    taxPaise: order.taxPaise,
    taxSnapshot: order.taxSnapshot,
    discountPaise: order.discountPaise,
    totalPaise: order.totalPaise,
    paymentMethod: order.paymentMethod,
    orderStatus: order.orderStatus,
    paymentStatus: order.paymentStatus,
    reservationStatus: order.reservationStatus,
    reservationExpiresAt: order.reservationExpiresAt,
    pickupNotes: order.pickupNotes ?? null,
    cancelledReason: order.cancelledReason ?? null,
    cancelledBy: order.cancelledBy ?? null,
    readyForPickupAt: order.readyForPickupAt ?? null,
    collectedAt: order.collectedAt ?? null,
    completedBy: order.completedBy ? order.completedBy.toString() : null,
    needsManualReview: Boolean(order.needsManualReview),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };

  if (payments !== undefined) {
    formatted.payments = payments.map((p) =>
      formatPayment(p, { includeAdminMetadata: includeAdminPaymentMetadata })
    );
  }

  return formatted;
}

/**
 * Loads and validates all snapshots sequentially inside the active transaction.
 * MongoDB does not support parallel operations on a single transaction session.
 */
async function buildOrderSnapshots(normalizedItems, dbSession) {
  const snapshots = [];
  let subtotalPaise = 0;

  for (const item of normalizedItems) {
    const variant = await ProductVariant.findById(item.variantId).session(dbSession).lean();
    if (!variant || !variant.isActive || variant.isArchived) {
      throw new AppError(
        'VARIANT_UNAVAILABLE',
        'One or more selected product variants are unavailable',
        409,
        [{ variantId: item.variantId }]
      );
    }

    const product = await Product.findById(variant.productId).session(dbSession).lean();
    if (!product || !product.isActive || product.isArchived) {
      throw new AppError(
        'PRODUCT_UNAVAILABLE',
        'One or more selected products are unavailable',
        409,
        [{ productId: variant.productId.toString(), variantId: item.variantId }]
      );
    }

    const category = await Category.findById(product.categoryId)
      .select('name isActive')
      .session(dbSession)
      .lean();
    const brand = await Brand.findById(product.brandId)
      .select('name isActive')
      .session(dbSession)
      .lean();

    if (!category || !brand) {
      throw new AppError('CATALOG_REFERENCE_MISSING', 'Product category or brand is missing', 409);
    }

    const lineTotalPaise = variant.pricePaise * item.quantity;
    if (!Number.isSafeInteger(lineTotalPaise) || lineTotalPaise <= 0) {
      throw new AppError('INVALID_ORDER_TOTAL', 'Computed line total is invalid', 409);
    }
    subtotalPaise += lineTotalPaise;

    const imageUrl = variant.images?.[0]?.url || product.images?.[0]?.url || null;

    snapshots.push({
      productId: product._id,
      variantId: variant._id,
      sku: variant.sku,
      name: product.name,
      variantLabel: variant.label,
      optionValues: variant.optionValues || {},
      brandName: brand.name,
      categoryName: category.name,
      imageUrl,
      unitPricePaise: variant.pricePaise,
      quantity: item.quantity,
      lineTotalPaise,
    });
  }

  return { snapshots, subtotalPaise };
}

function assertIdempotencyReplayMatch(existingOrder, requestHash) {
  if (existingOrder.idempotencyRequestHash !== requestHash) {
    throw new AppError(
      'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
      'Idempotency-Key was already used with a different checkout request payload',
      409
    );
  }
}

export async function createOrder(
  { paymentMethod, pickupNotes = null, items: explicitItems, guest },
  authUser = null,
  idempotencyKey = null
) {
  const isGuestOrder = !authUser;

  if (authUser && authUser.role !== 'customer') {
    throw new AppError(
      'FORBIDDEN',
      'Only customer accounts or guest shoppers can place checkout orders',
      403
    );
  }

  let customerSnapshot;
  let sourceItems = explicitItems;
  let expectedCartVersion = null;

  if (isGuestOrder) {
    if (!guest) {
      throw new AppError(
        'GUEST_CONTACT_REQUIRED',
        'Guest checkout requires name, email, and phone',
        422
      );
    }
    if (!explicitItems || explicitItems.length === 0) {
      throw new AppError('ITEMS_REQUIRED', 'Order items are required for guest checkout', 422);
    }
    customerSnapshot = {
      name: guest.name,
      email: guest.email.toLowerCase(),
      phone: guest.phone,
    };
  } else {
    const dbUser = await User.findById(authUser.id).select('name email phone isActive').lean();
    if (!dbUser || !dbUser.isActive) {
      throw new AppError('AUTH_INVALID_USER', 'Account is inactive or no longer exists', 401);
    }
    customerSnapshot = {
      name: dbUser.name,
      email: dbUser.email.toLowerCase(),
      phone: dbUser.phone || null,
    };

    if (!sourceItems || sourceItems.length === 0) {
      const cart = await Cart.findOne({ userId: authUser.id }).lean();
      if (!cart || cart.items.length === 0) {
        throw new AppError('CART_EMPTY', 'Your cart is empty', 400);
      }
      expectedCartVersion = cart.cartVersion ?? 0;
      sourceItems = cart.items.map((i) => ({
        variantId: i.variantId.toString(),
        quantity: i.quantity,
      }));
    }
  }

  const normalizedItems = normalizeItems(sourceItems);
  const idempotencyScope = isGuestOrder
    ? `guest:${sha256(`${customerSnapshot.email}|${customerSnapshot.phone || ''}`)}`
    : `user:${authUser.id}`;
  const cleanIdempotencyKey =
    idempotencyKey && idempotencyKey.trim().length > 0 ? idempotencyKey.trim() : undefined;
  const idempotencyRequestHash = cleanIdempotencyKey
    ? buildRequestHash({
        items: normalizedItems,
        paymentMethod,
        customerSnapshot,
        pickupNotes,
      })
    : undefined;

  // Fast-path idempotency check before opening a transaction
  if (cleanIdempotencyKey) {
    const existing = await Order.findOne({
      idempotencyScope,
      idempotencyKey: cleanIdempotencyKey,
    }).lean();
    if (existing) {
      assertIdempotencyReplayMatch(existing, idempotencyRequestHash);
      const recoveredToken = recoverGuestTokenIfVerified(
        existing,
        idempotencyScope,
        cleanIdempotencyKey
      );
      return {
        order: formatOrder(existing),
        ...(recoveredToken ? { guestAccessToken: recoveredToken } : {}),
        idempotentReplay: true,
      };
    }
  }

  // Ensure singleton settings exist before transaction
  await ensureDefaultSettings();

  // Pre-ensure hashed guest contact guard docs outside the transaction so concurrent
  // first-time guest PAY_AT_STORE checkouts serialize cleanly via WriteConflict without
  // racing on upsert _id creation.
  const guestPickupGuardKeys =
    isGuestOrder && paymentMethod === 'PAY_AT_STORE'
      ? getGuestPickupGuardKeys(customerSnapshot)
      : [];
  if (guestPickupGuardKeys.length > 0) {
    await ensureGuestPickupGuardDocs(guestPickupGuardKeys);
  }

  // Derive guest token deterministically when an Idempotency-Key is supplied so retries
  // recover the token without ever persisting plaintext in MongoDB.
  const plainGuestToken = isGuestOrder
    ? cleanIdempotencyKey
      ? deriveGuestToken(idempotencyScope, cleanIdempotencyKey)
      : crypto.randomBytes(32).toString('hex')
    : null;
  const guestAccessTokenHash = plainGuestToken ? sha256(plainGuestToken) : undefined;
  const guestAccessExpiresAt = plainGuestToken
    ? new Date(Date.now() + GUEST_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000)
    : null;

  const dbSession = await mongoose.startSession();
  let createdOrder = null;

  try {
    await dbSession.withTransaction(async () => {
      const env = getEnv();
      const settings = await StoreSetting.findById('default').session(dbSession).lean();

      // Enforce active PAY_AT_STORE reservation caps with shared-document write locks
      // so concurrent checkouts cannot bypass the cap via MongoDB snapshot write-skew.
      if (paymentMethod === 'PAY_AT_STORE') {
        if (isGuestOrder) {
          for (const key of guestPickupGuardKeys) {
            const lockedGuard = await Counter.findOneAndUpdate(
              { _id: key },
              { $inc: { seq: 1 } },
              { returnDocument: 'after', session: dbSession }
            ).lean();
            if (!lockedGuard) {
              throw new AppError(
                'CONCURRENT_CHECKOUT_CONFLICT',
                'Could not acquire reservation lock. Please retry checkout.',
                409
              );
            }
          }

          const cap = settings?.maxActiveGuestPickupOrders ?? env.MAX_ACTIVE_GUEST_PICKUP_ORDERS;
          const activeGuestPickups = await Order.countDocuments({
            isGuestOrder: true,
            paymentMethod: 'PAY_AT_STORE',
            orderStatus: { $in: ACTIVE_PICKUP_ORDER_STATUSES },
            reservationStatus: 'RESERVED',
            $or: [
              { 'customerSnapshot.email': customerSnapshot.email },
              ...(customerSnapshot.phone
                ? [{ 'customerSnapshot.phone': customerSnapshot.phone }]
                : []),
            ],
          }).session(dbSession);

          if (activeGuestPickups >= cap) {
            throw new AppError(
              'GUEST_PICKUP_LIMIT_REACHED',
              `Maximum of ${cap} active Pay-at-Store reservations allowed per guest contact`,
              429
            );
          }
        } else {
          const lockedCustomer = await User.findOneAndUpdate(
            { _id: authUser.id, isActive: true },
            { $inc: { _pickupGuardVersion: 1 } },
            { returnDocument: 'after', session: dbSession }
          ).lean();
          if (!lockedCustomer) {
            throw new AppError(
              'AUTH_INVALID_USER',
              'Account is inactive or no longer exists',
              401
            );
          }

          const cap =
            settings?.maxActiveCustomerPickupOrders ?? env.MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS;
          const activeCustomerPickups = await Order.countDocuments({
            isGuestOrder: false,
            userId: authUser.id,
            paymentMethod: 'PAY_AT_STORE',
            orderStatus: { $in: ACTIVE_PICKUP_ORDER_STATUSES },
            reservationStatus: 'RESERVED',
          }).session(dbSession);

          if (activeCustomerPickups >= cap) {
            throw new AppError(
              'CUSTOMER_PICKUP_LIMIT_REACHED',
              `Maximum of ${cap} active Pay-at-Store reservations allowed per account`,
              429
            );
          }
        }
      }

      // 1. Validate catalog & build immutable snapshots (authoritative server prices)
      const { snapshots, subtotalPaise } = await buildOrderSnapshots(normalizedItems, dbSession);

      // 2. Compute tax strictly from store_settings
      const taxBreakdown = calculateTax(subtotalPaise, settings);

      // 3. Allocate sequential order number
      const now = new Date();
      const orderNumber = await nextOrderNumber(now, dbSession);

      // 4. Compute reservation TTL
      const ttlMs =
        paymentMethod === 'RAZORPAY'
          ? (settings?.onlineReservationTtlMinutes ?? 15) * 60 * 1000
          : (settings?.pickupReservationTtlHours ?? 24) * 60 * 60 * 1000;
      const reservationExpiresAt = new Date(now.getTime() + ttlMs);

      const initialOrderStatus = paymentMethod === 'RAZORPAY' ? 'PENDING_PAYMENT' : 'CONFIRMED';

      const [orderDoc] = await Order.create(
        [
          {
            orderNumber,
            userId: authUser ? authUser.id : null,
            isGuestOrder,
            ...(guestAccessTokenHash ? { guestAccessTokenHash } : {}),
            guestAccessExpiresAt,
            customerSnapshot,
            items: snapshots,
            subtotalPaise: taxBreakdown.subtotalPaise,
            taxPaise: taxBreakdown.taxPaise,
            taxSnapshot: taxBreakdown.taxSnapshot,
            discountPaise: 0,
            totalPaise: taxBreakdown.totalPaise,
            paymentMethod,
            orderStatus: initialOrderStatus,
            paymentStatus: 'PENDING',
            reservationStatus: 'RESERVED',
            reservationExpiresAt,
            pickupNotes: pickupNotes ?? null,
            ...(cleanIdempotencyKey
              ? {
                  idempotencyScope,
                  idempotencyKey: cleanIdempotencyKey,
                  idempotencyRequestHash,
                }
              : {}),
          },
        ],
        { session: dbSession }
      );

      // 5. Atomically reserve variant stock & append RESERVE ledger records
      await reserveVariants(
        normalizedItems,
        {
          orderId: orderDoc._id,
          reason: `ORDER_${orderNumber}`,
          performedBy: authUser ? authUser.id : null,
        },
        dbSession
      );

      // 6. Create local payment placeholder (NO external Razorpay HTTP call in Phase 3A)
      await Payment.create(
        [
          {
            orderId: orderDoc._id,
            provider: paymentMethod === 'RAZORPAY' ? 'RAZORPAY' : 'STORE',
            method: paymentMethod === 'RAZORPAY' ? 'ONLINE' : 'PENDING_STORE',
            amountPaise: taxBreakdown.totalPaise,
            currency: 'INR',
            status: paymentMethod === 'RAZORPAY' ? 'CREATED' : 'PENDING',
          },
        ],
        { session: dbSession }
      );

      // 7. Clear authenticated customer's cart ONLY if cartVersion still matches the snapshot
      if (!isGuestOrder && expectedCartVersion !== null) {
        await Cart.updateOne(
          { userId: authUser.id, cartVersion: expectedCartVersion },
          { $set: { items: [] }, $inc: { cartVersion: 1 } },
          { session: dbSession }
        );
      }

      // 8. Enqueue transactional order confirmation outbox email inside the SAME transaction
      const confirmEventType =
        paymentMethod === 'RAZORPAY'
          ? 'ORDER_CONFIRMED_ONLINE'
          : 'ORDER_CONFIRMED_PAY_AT_STORE';
      await enqueueNotification(
        {
          idempotencyKey: `order:${orderDoc._id.toString()}:${confirmEventType}`,
          eventType: confirmEventType,
          recipientEmail: customerSnapshot.email,
          userId: authUser ? authUser.id : null,
          orderId: orderDoc._id,
          paymentRef: paymentMethod === 'RAZORPAY' ? 'RAZORPAY' : 'STORE',
          templateData: buildOrderTemplateData(orderDoc),
        },
        dbSession
      );

      createdOrder = orderDoc.toObject();
    });
  } catch (err) {
    // Handle concurrent duplicate checkout racing on { idempotencyScope, idempotencyKey }
    // or deterministic guestAccessTokenHash
    if (
      err?.code === 11000 &&
      cleanIdempotencyKey &&
      (err?.keyPattern?.idempotencyKey ||
        err?.keyPattern?.idempotencyScope ||
        err?.keyPattern?.guestAccessTokenHash)
    ) {
      const winner = await Order.findOne({
        idempotencyScope,
        idempotencyKey: cleanIdempotencyKey,
      }).lean();
      if (winner) {
        assertIdempotencyReplayMatch(winner, idempotencyRequestHash);
        const recoveredToken = recoverGuestTokenIfVerified(
          winner,
          idempotencyScope,
          cleanIdempotencyKey
        );
        return {
          order: formatOrder(winner),
          ...(recoveredToken ? { guestAccessToken: recoveredToken } : {}),
          idempotentReplay: true,
        };
      }
    }
    throw err;
  } finally {
    await dbSession.endSession();
  }

  return {
    order: formatOrder(createdOrder),
    ...(plainGuestToken ? { guestAccessToken: plainGuestToken } : {}),
    idempotentReplay: false,
  };
}

export async function listMyOrders(userId, { orderStatus, page = 1, limit = 20 } = {}) {
  const filter = { userId };
  if (orderStatus) filter.orderStatus = orderStatus;

  const skip = (page - 1) * limit;
  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    items: orders.map((o) => formatOrder(o)),
    pagination: { page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
  };
}

export async function getMyOrder(userId, orderId) {
  const order = await Order.findOne({ _id: orderId, userId }).lean();
  if (!order) {
    throw new AppError('NOT_FOUND', 'Order not found', 404);
  }
  const payments = await Payment.find({ orderId: order._id }).sort({ createdAt: -1 }).lean();
  return formatOrder(order, payments);
}

async function findGuestOrderByToken(orderNumber, rawToken) {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.trim().length < 16) {
    throw new AppError('NOT_FOUND', 'Order not found', 404);
  }
  const tokenHash = sha256(rawToken.trim());
  const order = await Order.findOne({
    orderNumber,
    isGuestOrder: true,
    guestAccessTokenHash: tokenHash,
  }).lean();

  if (!order) {
    throw new AppError('NOT_FOUND', 'Order not found', 404);
  }
  if (order.guestAccessExpiresAt && order.guestAccessExpiresAt <= new Date()) {
    throw new AppError('NOT_FOUND', 'Order not found', 404);
  }
  return order;
}

export async function getGuestOrder(orderNumber, rawToken) {
  const order = await findGuestOrderByToken(orderNumber, rawToken);
  const payments = await Payment.find({ orderId: order._id }).sort({ createdAt: -1 }).lean();
  return formatOrder(order, payments);
}

export async function cancelMyOrder(userId, orderId, reason = 'Cancelled by customer') {
  return cancelOrderInternal({
    orderFilter: { _id: orderId, userId },
    actor: 'CUSTOMER',
    actorUserId: userId,
    reason,
    allowPaid: false,
    allowReadyForPickup: false,
    notFoundError: new AppError('NOT_FOUND', 'Order not found', 404),
  });
}

export async function cancelGuestOrder(orderNumber, rawToken, reason = 'Cancelled by guest') {
  const guestOrder = await findGuestOrderByToken(orderNumber, rawToken);
  return cancelOrderInternal({
    orderFilter: { _id: guestOrder._id, isGuestOrder: true },
    actor: 'GUEST',
    actorUserId: null,
    reason,
    allowPaid: false,
    allowReadyForPickup: false,
    notFoundError: new AppError('NOT_FOUND', 'Order not found', 404),
  });
}

export async function adminCancelOrder(orderId, adminUserId, reason) {
  return cancelOrderInternal({
    orderFilter: { _id: orderId },
    actor: 'ADMIN',
    actorUserId: adminUserId,
    reason,
    allowPaid: true,
    allowReadyForPickup: true,
    notFoundError: new AppError('NOT_FOUND', 'Order not found', 404),
  });
}

async function cancelOrderInternal({
  orderFilter,
  actor,
  actorUserId,
  reason,
  allowPaid,
  allowReadyForPickup,
  notFoundError,
}) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await Order.findOne(orderFilter).session(dbSession).lean();
      if (!existing) {
        throw notFoundError;
      }

      if (existing.orderStatus === 'COLLECTED') {
        throw new AppError(
          'ORDER_ALREADY_COLLECTED',
          'A collected order cannot be cancelled',
          409
        );
      }

      if (existing.orderStatus === 'CANCELLED' || existing.orderStatus === 'EXPIRED') {
        throw new AppError(
          'INVALID_ORDER_TRANSITION',
          `Order is already ${existing.orderStatus}`,
          409
        );
      }

      if (!allowReadyForPickup && existing.orderStatus === 'READY_FOR_PICKUP') {
        throw new AppError(
          'CANNOT_CANCEL_READY_ORDER',
          'Orders ready for pickup cannot be self-cancelled; please contact the shop',
          409
        );
      }

      if (!allowPaid && existing.paymentStatus === 'PAID') {
        throw new AppError(
          'CANNOT_SELF_CANCEL_PAID_ORDER',
          'Paid online orders cannot be self-cancelled; please contact the shop',
          409
        );
      }

      const nextPaymentStatus =
        existing.paymentStatus === 'PAID' ? 'REFUND_PENDING' : 'VOID';
      const nextReservationStatus =
        existing.reservationStatus === 'RESERVED' ? 'RELEASED' : existing.reservationStatus;

      const updated = await Order.findOneAndUpdate(
        {
          _id: existing._id,
          orderStatus: { $nin: ['COLLECTED', 'CANCELLED', 'EXPIRED'] },
        },
        {
          $set: {
            orderStatus: 'CANCELLED',
            paymentStatus: nextPaymentStatus,
            reservationStatus: nextReservationStatus,
            cancelledReason: reason || null,
            cancelledBy: actor,
          },
        },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!updated) {
        throw new AppError(
          'INVALID_ORDER_TRANSITION',
          'Order state changed concurrently and could not be cancelled',
          409
        );
      }

      // Release stock ONLY if currently RESERVED (never release COMMITTED stock or auto-restock refunds)
      if (existing.reservationStatus === 'RESERVED') {
        await releaseVariants(
          existing.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
          {
            orderId: existing._id,
            type: 'RELEASE',
            reason: reason || `CANCELLED_BY_${actor}`,
            performedBy: actorUserId,
          },
          dbSession
        );
      }

      // Mark stale unpaid local payment records as FAILED
      if (existing.paymentStatus !== 'PAID') {
        await Payment.updateMany(
          { orderId: existing._id, status: { $in: ['CREATED', 'PENDING'] } },
          { $set: { status: 'FAILED', failureDescription: `Order cancelled by ${actor}` } },
          { session: dbSession }
        );
      }

      await enqueueNotification(
        {
          idempotencyKey: `order:${updated._id.toString()}:ORDER_CANCELLED`,
          eventType: 'ORDER_CANCELLED',
          recipientEmail: updated.customerSnapshot?.email,
          userId: updated.userId || null,
          orderId: updated._id,
          templateData: buildOrderTemplateData(updated, {
            reason: reason || `Cancelled by ${actor.toLowerCase()}`,
          }),
        },
        dbSession
      );

      formatted = formatOrder(updated);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function listAdminOrders({
  orderStatus,
  paymentStatus,
  paymentMethod,
  needsManualReview,
  q,
  page = 1,
  limit = 20,
} = {}) {
  const filter = {};
  if (orderStatus) filter.orderStatus = orderStatus;
  if (paymentStatus) filter.paymentStatus = paymentStatus;
  if (paymentMethod) filter.paymentMethod = paymentMethod;
  if (typeof needsManualReview === 'boolean') filter.needsManualReview = needsManualReview;
  if (q) {
    const safe = new RegExp(escapeRegex(q), 'i');
    filter.$or = [
      { orderNumber: safe },
      { 'customerSnapshot.email': safe },
      { 'customerSnapshot.phone': safe },
      { 'customerSnapshot.name': safe },
    ];
  }

  const skip = (page - 1) * limit;
  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    items: orders.map((o) => formatOrder(o)),
    pagination: { page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
  };
}

export async function getAdminOrderById(orderId, actorRole = null) {
  const order = await Order.findById(orderId).lean();
  if (!order) {
    throw new AppError('NOT_FOUND', 'Order not found', 404);
  }
  const payments = await Payment.find({ orderId: order._id }).sort({ createdAt: -1 }).lean();
  const isAdmin = actorRole === 'admin';
  const isStaff = actorRole === 'staff';
  return formatOrder(order, payments, {
    includeAdminPaymentMetadata: isAdmin,
    omitCustomerEmail: isStaff,
  });
}

const ALLOWED_FULFILLMENT_TRANSITIONS = Object.freeze({
  CONFIRMED: ['PACKING', 'READY_FOR_PICKUP'],
  PACKING: ['READY_FOR_PICKUP'],
});

export async function advanceOrderStatus(orderId, targetStatus) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await Order.findById(orderId).session(dbSession).lean();
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Order not found', 404);
      }

      const allowedNext = ALLOWED_FULFILLMENT_TRANSITIONS[existing.orderStatus] || [];
      if (!allowedNext.includes(targetStatus)) {
        throw new AppError(
          'INVALID_ORDER_TRANSITION',
          `Cannot transition order from ${existing.orderStatus} to ${targetStatus}`,
          409
        );
      }

      const patch = { orderStatus: targetStatus };
      if (targetStatus === 'READY_FOR_PICKUP') {
        patch.readyForPickupAt = new Date();
      }

      const updated = await Order.findOneAndUpdate(
        { _id: orderId, orderStatus: existing.orderStatus },
        { $set: patch },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!updated) {
        throw new AppError(
          'INVALID_ORDER_TRANSITION',
          'Order status changed concurrently',
          409
        );
      }

      if (targetStatus === 'READY_FOR_PICKUP') {
        await enqueueNotification(
          {
            idempotencyKey: `order:${updated._id.toString()}:ORDER_READY_FOR_PICKUP`,
            eventType: 'ORDER_READY_FOR_PICKUP',
            recipientEmail: updated.customerSnapshot?.email,
            userId: updated.userId || null,
            orderId: updated._id,
            templateData: buildOrderTemplateData(updated),
          },
          dbSession
        );
      }

      formatted = formatOrder(updated);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

/**
 * Staff or Admin verifies pickup and marks READY_FOR_PICKUP -> COLLECTED.
 * For PAY_AT_STORE orders, records the tender (`CASH` | `UPI` | `CARD`) and
 * atomically commits reserved variant stock to sold (`COMMIT_SALE`).
 */
export async function collectOrder(orderId, actorUserId, { collectedMethod } = {}) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await Order.findById(orderId).session(dbSession).lean();
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Order not found', 404);
      }

      if (existing.orderStatus !== 'READY_FOR_PICKUP') {
        throw new AppError(
          'INVALID_ORDER_TRANSITION',
          `Only READY_FOR_PICKUP orders can be collected (current: ${existing.orderStatus})`,
          409
        );
      }

      const now = new Date();
      let nextPaymentStatus = existing.paymentStatus;
      let nextReservationStatus = existing.reservationStatus;

      if (existing.paymentMethod === 'PAY_AT_STORE' && existing.paymentStatus !== 'PAID') {
        if (!collectedMethod) {
          throw new AppError(
            'TENDER_METHOD_REQUIRED',
            'collectedMethod (CASH, UPI, or CARD) is required when collecting a PAY_AT_STORE order',
            422
          );
        }

        await commitVariants(
          existing.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
          {
            orderId: existing._id,
            reason: `COLLECTED_${existing.orderNumber}`,
            performedBy: actorUserId,
          },
          dbSession
        );

        await Payment.findOneAndUpdate(
          { orderId: existing._id, provider: 'STORE' },
          {
            $set: {
              method: collectedMethod,
              status: 'CAPTURED',
              capturedAt: now,
              recordedBy: actorUserId,
            },
          },
          { session: dbSession }
        );

        nextPaymentStatus = 'PAID';
        nextReservationStatus = 'COMMITTED';
      } else if (existing.paymentStatus !== 'PAID') {
        throw new AppError(
          'ORDER_NOT_PAID',
          'Cannot mark an unpaid online order as collected',
          409
        );
      }

      const updated = await Order.findOneAndUpdate(
        { _id: existing._id, orderStatus: 'READY_FOR_PICKUP' },
        {
          $set: {
            orderStatus: 'COLLECTED',
            paymentStatus: nextPaymentStatus,
            reservationStatus: nextReservationStatus,
            collectedAt: now,
            completedBy: actorUserId,
          },
        },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!updated) {
        throw new AppError('INVALID_ORDER_TRANSITION', 'Order state changed concurrently', 409);
      }

      await enqueueNotification(
        {
          idempotencyKey: `order:${updated._id.toString()}:ORDER_COLLECTED`,
          eventType: 'ORDER_COLLECTED',
          recipientEmail: updated.customerSnapshot?.email,
          userId: updated.userId || null,
          orderId: updated._id,
          templateData: buildOrderTemplateData(updated, {
            collectedMethod:
              existing.paymentMethod === 'PAY_AT_STORE' ? collectedMethod : 'Online (Razorpay)',
          }),
        },
        dbSession
      );

      formatted = formatOrder(updated);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function markNoShow(orderId, adminUserId) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const updated = await Order.findOneAndUpdate(
        {
          _id: orderId,
          orderStatus: 'READY_FOR_PICKUP',
          paymentStatus: { $in: ['PENDING', 'FAILED'] },
          reservationStatus: 'RESERVED',
        },
        {
          $set: {
            orderStatus: 'EXPIRED',
            paymentStatus: 'VOID',
            reservationStatus: 'EXPIRED',
            cancelledBy: 'ADMIN',
            cancelledReason: 'PICKUP_NO_SHOW',
          },
        },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!updated) {
        const exists = await Order.findById(orderId).session(dbSession).lean();
        if (!exists) {
          throw new AppError('NOT_FOUND', 'Order not found', 404);
        }
        throw new AppError(
          'INVALID_ORDER_TRANSITION',
          'Only unpaid, reserved READY_FOR_PICKUP orders can be marked as no-show',
          409
        );
      }

      await releaseVariants(
        updated.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
        {
          orderId: updated._id,
          type: 'EXPIRE_RELEASE',
          reason: `NO_SHOW_${updated.orderNumber}`,
          performedBy: adminUserId,
        },
        dbSession
      );

      await Payment.updateMany(
        { orderId: updated._id, status: { $in: ['CREATED', 'PENDING'] } },
        { $set: { status: 'FAILED', failureDescription: 'Pickup no-show' } },
        { session: dbSession }
      );

      formatted = formatOrder(updated);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}
