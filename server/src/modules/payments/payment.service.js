import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { getEnv, MAX_RAZORPAY_TIMEOUT_MS } from '../../config/env.js';
import {
  getRazorpayClient,
  getRazorpayTimeoutMs,
  runWithRazorpayTimeout,
} from '../../config/razorpay.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { Order } from '../orders/order.model.js';
import { releaseVariants } from '../inventory/inventory.service.js';
import {
  buildOrderTemplateData,
  enqueueNotification,
} from '../notifications/notification.service.js';
import { Payment } from './payment.model.js';

export const INITIATION_LEASE_MS = 30_000;

if (MAX_RAZORPAY_TIMEOUT_MS >= INITIATION_LEASE_MS) {
  throw new Error(
    `MAX_RAZORPAY_TIMEOUT_MS (${MAX_RAZORPAY_TIMEOUT_MS}) must be strictly less than INITIATION_LEASE_MS (${INITIATION_LEASE_MS})`
  );
}

const TIMEOUT_ERROR_CODES = new Set(['RAZORPAY_TIMEOUT', 'ECONNABORTED', 'ETIMEDOUT']);

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function isOrderEligibleForInitiation(order, now = new Date()) {
  return (
    order.paymentMethod === 'RAZORPAY' &&
    order.orderStatus === 'PENDING_PAYMENT' &&
    order.reservationStatus === 'RESERVED' &&
    ['PENDING', 'FAILED'].includes(order.paymentStatus) &&
    order.reservationExpiresAt > now
  );
}

export function isDefiniteProviderRejection(err) {
  if (!err) return false;
  if (err.isTimeout === true || TIMEOUT_ERROR_CODES.has(err.code)) {
    return false;
  }
  const status =
    err?.statusCode ?? err?.status ?? err?.error?.statusCode ?? err?.error?.http_status_code;
  if (!Number.isInteger(status) || status < 400 || status >= 500) {
    return false;
  }
  // 408 Request Timeout and 429 Too Many Requests are ambiguous/transient, never definite rejections
  if (status === 408 || status === 429) {
    return false;
  }
  return true;
}

function safeErrorSummary(err) {
  const raw = err?.error?.description || err?.message || err?.code || 'Provider error';
  return String(raw).slice(0, 240);
}

/**
 * Verifies Razorpay Checkout signature using official HMAC-SHA256 construction:
 *   HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)
 * compared using crypto.timingSafeEqual.
 */
export function verifyRazorpayCheckoutSignature(
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature
) {
  const env = getEnv();
  const expectedHex = crypto
    .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(String(razorpaySignature).toLowerCase(), 'hex');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Loads an order strictly enforcing ownership:
 * - Authenticated customer: must have role === 'customer' and own order.userId.
 * - Guest: must provide orderNumber + valid guestAccessToken (uniform 404 on any mismatch).
 */
async function loadAuthorizedOrder({ orderId, orderNumber, guestToken }, authUser) {
  if (authUser) {
    if (authUser.role !== 'customer') {
      throw new AppError(
        'FORBIDDEN',
        'Only customer order owners or guests with a valid token may access payment endpoints',
        403
      );
    }
    const query = orderId
      ? { _id: orderId, userId: authUser.id }
      : { orderNumber, userId: authUser.id };
    const order = await Order.findOne(query).lean();
    if (!order) {
      throw new AppError('NOT_FOUND', 'Order not found', 404);
    }
    return order;
  }

  if (!orderNumber || !guestToken || typeof guestToken !== 'string' || guestToken.trim().length < 16) {
    throw new AppError('NOT_FOUND', 'Order not found', 404);
  }
  const tokenHash = sha256(guestToken.trim());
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

function assertOrderEligibility(order, now = new Date()) {
  if (order.paymentMethod !== 'RAZORPAY') {
    throw new AppError(
      'INVALID_PAYMENT_METHOD',
      'Razorpay order creation is only allowed for RAZORPAY orders',
      400
    );
  }

  if (order.paymentStatus === 'PAID') {
    throw new AppError('ORDER_ALREADY_PAID', 'This order has already been paid', 409);
  }

  if (order.orderStatus === 'EXPIRED' || order.reservationStatus === 'EXPIRED') {
    throw new AppError(
      'RESERVATION_EXPIRED',
      'Order reservation has expired; please place a new order',
      409
    );
  }

  if (
    order.orderStatus !== 'PENDING_PAYMENT' ||
    order.reservationStatus !== 'RESERVED' ||
    !['PENDING', 'FAILED'].includes(order.paymentStatus)
  ) {
    throw new AppError(
      'INVALID_ORDER_STATE',
      `Order is not eligible for payment initiation (status: ${order.orderStatus})`,
      409
    );
  }

  if (order.reservationExpiresAt <= now) {
    throw new AppError(
      'RESERVATION_EXPIRED',
      'Order reservation has expired; please place a new order',
      409
    );
  }
}

/**
 * Creates (or reuses) a Razorpay order for an eligible local RAZORPAY order using a
 * fenced lease to prevent concurrent duplicate provider order creation.
 *
 * - Never holds a MongoDB transaction open during the Razorpay HTTP call.
 * - Does NOT blindly retry after ambiguous provider timeouts/network errors.
 * - Revalidates local order eligibility before accepting the provider order ID.
 * - Preserves any orphaned provider order IDs for reconciliation/manual review.
 */
export async function createRazorpayOrder(
  { orderId, orderNumber, guestToken },
  authUser = null
) {
  const order = await loadAuthorizedOrder({ orderId, orderNumber, guestToken }, authUser);
  assertOrderEligibility(order);

  const payment = await Payment.findOne({ orderId: order._id, provider: 'RAZORPAY' }).lean();
  if (!payment) {
    throw new AppError('PAYMENT_RECORD_NOT_FOUND', 'Local payment record not found', 404);
  }

  const env = getEnv();

  // Reuse an already-persisted Razorpay order
  if (payment.razorpayOrderId && ['CREATED', 'PENDING'].includes(payment.status)) {
    return {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      razorpayOrderId: payment.razorpayOrderId,
      amountPaise: order.totalPaise,
      currency: 'INR',
      keyId: env.RAZORPAY_KEY_ID,
      reused: true,
    };
  }

  if (payment.initiationStatus === 'UNKNOWN_PENDING_RECONCILIATION') {
    throw new AppError(
      'PAYMENT_INITIATION_PENDING_RECONCILIATION',
      'Previous payment initiation outcome is unknown and requires reconciliation before retrying',
      409
    );
  }

  // Atomically claim the initiation lease with a unique fencing token
  const leaseToken = crypto.randomUUID();
  const claimNow = new Date();
  const leaseExpiresAt = new Date(claimNow.getTime() + INITIATION_LEASE_MS);

  const claimed = await Payment.findOneAndUpdate(
    {
      _id: payment._id,
      razorpayOrderId: { $exists: false },
      $or: [
        { initiationStatus: { $in: ['IDLE', 'FAILED', null] } },
        { initiationStatus: 'INITIATING', initiationLeaseExpiresAt: { $lte: claimNow } },
      ],
    },
    {
      $set: {
        initiationStatus: 'INITIATING',
        initiationLeaseToken: leaseToken,
        initiationLeaseExpiresAt: leaseExpiresAt,
      },
      $inc: { initiationAttemptCount: 1 },
    },
    { returnDocument: 'after' }
  ).lean();

  if (!claimed) {
    const latest = await Payment.findById(payment._id).lean();
    if (latest?.razorpayOrderId && ['CREATED', 'PENDING'].includes(latest.status)) {
      return {
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        razorpayOrderId: latest.razorpayOrderId,
        amountPaise: order.totalPaise,
        currency: 'INR',
        keyId: env.RAZORPAY_KEY_ID,
        reused: true,
      };
    }
    if (latest?.initiationStatus === 'UNKNOWN_PENDING_RECONCILIATION') {
      throw new AppError(
        'PAYMENT_INITIATION_PENDING_RECONCILIATION',
        'Previous payment initiation outcome is unknown and requires reconciliation before retrying',
        409
      );
    }
    throw new AppError(
      'PAYMENT_INITIATION_IN_PROGRESS',
      'Payment initiation is already in progress for this order',
      409
    );
  }

  // External HTTP call strictly OUTSIDE any MongoDB transaction, bounded by RAZORPAY_TIMEOUT_MS
  const razorpay = getRazorpayClient();
  const timeoutMs = getRazorpayTimeoutMs();
  let rzpOrder;
  try {
    rzpOrder = await runWithRazorpayTimeout(
      () =>
        razorpay.orders.create({
          amount: order.totalPaise,
          currency: 'INR',
          receipt: order.orderNumber,
          notes: {
            localOrderId: order._id.toString(),
            orderNumber: order.orderNumber,
          },
        }),
      {
        timeoutMs,
        operationName: 'orders.create',
        onLateResolve: async (lateOrder) => {
          const lateOrderId =
            typeof lateOrder?.id === 'string' && lateOrder.id.trim()
              ? lateOrder.id.trim()
              : null;
          if (!lateOrderId) {
            logger.warn(
              { orderId: order._id.toString(), paymentId: payment._id.toString() },
              'Timed-out Razorpay orders.create resolved without a valid order ID'
            );
            return;
          }
          // Atomic conditional additive update: never overwrites razorpayOrderId, initiationStatus,
          // or any active lease, and never records an ID that is already the canonical razorpayOrderId.
          const orphanRes = await Payment.updateOne(
            {
              _id: payment._id,
              razorpayOrderId: { $ne: lateOrderId },
            },
            { $addToSet: { orphanProviderOrderIds: lateOrderId } }
          );
          if (orphanRes.matchedCount === 0) {
            logger.info(
              {
                orderId: order._id.toString(),
                paymentId: payment._id.toString(),
                canonicalRazorpayOrderId: lateOrderId,
              },
              'Late Razorpay order response already matches canonical razorpayOrderId; skipped orphan recording'
            );
            return;
          }
          await Order.updateOne(
            { _id: order._id },
            { $set: { needsManualReview: true } }
          );
          logger.warn(
            {
              orderId: order._id.toString(),
              paymentId: payment._id.toString(),
              orphanRazorpayOrderId: lateOrderId,
            },
            'Captured late Razorpay order response after local initiation timeout'
          );
        },
        onLateReject: (lateErr) => {
          logger.warn(
            {
              orderId: order._id.toString(),
              paymentId: payment._id.toString(),
              err: safeErrorSummary(lateErr),
            },
            'Timed-out Razorpay orders.create subsequently rejected'
          );
        },
      }
    );
  } catch (err) {
    const diagnostic = safeErrorSummary(err);
    if (isDefiniteProviderRejection(err)) {
      // Compensating transaction per docs/ORDER_LIFECYCLE.md §4.1:
      // transition still-unpaid/still-reserved order to CANCELLED and release stock once.
      const compSession = await mongoose.startSession();
      try {
        await compSession.withTransaction(async () => {
          const failedPay = await Payment.findOneAndUpdate(
            {
              _id: payment._id,
              initiationStatus: 'INITIATING',
              initiationLeaseToken: leaseToken,
            },
            {
              $set: {
                status: 'FAILED',
                failureDescription: 'Payment gateway rejected order creation',
                initiationStatus: 'FAILED',
                initiationLeaseToken: null,
                initiationLeaseExpiresAt: null,
                initiationLastError: diagnostic,
              },
            },
            { returnDocument: 'after', session: compSession }
          ).lean();

          if (!failedPay) {
            // Lease lost — do not cancel order or release stock from a stale request
            return;
          }

          const cancelledOrder = await Order.findOneAndUpdate(
            {
              _id: order._id,
              orderStatus: 'PENDING_PAYMENT',
              paymentStatus: { $in: ['PENDING', 'FAILED'] },
              reservationStatus: 'RESERVED',
            },
            {
              $set: {
                orderStatus: 'CANCELLED',
                paymentStatus: 'VOID',
                reservationStatus: 'RELEASED',
                cancelledBy: 'SYSTEM',
                cancelledReason: 'PAYMENT_GATEWAY_INIT_FAILED',
              },
            },
            { returnDocument: 'after', session: compSession }
          ).lean();

          if (!cancelledOrder) {
            // Order was concurrently expired/cancelled/changed — never double-release stock
            return;
          }

          await releaseVariants(
            cancelledOrder.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
            {
              orderId: cancelledOrder._id,
              type: 'RELEASE',
              reason: 'PAYMENT_GATEWAY_INIT_FAILED',
              performedBy: null,
            },
            compSession
          );

          await enqueueNotification(
            {
              idempotencyKey: `order:${cancelledOrder._id.toString()}:PAYMENT_FAILED:init:${failedPay._id.toString()}`,
              eventType: 'PAYMENT_FAILED',
              recipientEmail: cancelledOrder.customerSnapshot?.email,
              userId: cancelledOrder.userId || null,
              orderId: cancelledOrder._id,
              paymentRef: failedPay._id.toString(),
              templateData: buildOrderTemplateData(cancelledOrder, {
                amountPaise: cancelledOrder.totalPaise,
                reason: 'Payment gateway could not initiate the payment',
              }),
            },
            compSession
          );

          await enqueueNotification(
            {
              idempotencyKey: `order:${cancelledOrder._id.toString()}:ORDER_CANCELLED`,
              eventType: 'ORDER_CANCELLED',
              recipientEmail: cancelledOrder.customerSnapshot?.email,
              userId: cancelledOrder.userId || null,
              orderId: cancelledOrder._id,
              templateData: buildOrderTemplateData(cancelledOrder, {
                reason: 'Payment gateway rejected order initiation',
              }),
            },
            compSession
          );
        });
      } catch (compErr) {
        logger.error(
          {
            orderId: order._id.toString(),
            paymentId: payment._id.toString(),
            err: safeErrorSummary(compErr),
          },
          'Compensating cancellation failed after definite Razorpay rejection'
        );
        await Order.updateOne({ _id: order._id }, { $set: { needsManualReview: true } }).catch(
          () => {}
        );
      } finally {
        await compSession.endSession();
      }

      throw new AppError(
        'PAYMENT_GATEWAY_ERROR',
        'Unable to initiate payment with Razorpay',
        502
      );
    }

    // Ambiguous failure (timeout, network drop, 5xx) — do NOT allow blind retry!
    await Payment.updateOne(
      { _id: payment._id, initiationStatus: 'INITIATING', initiationLeaseToken: leaseToken },
      {
        $set: {
          initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION',
          initiationLeaseToken: null,
          initiationLeaseExpiresAt: null,
          initiationLastError: diagnostic,
        },
      }
    );
    await Order.updateOne({ _id: order._id }, { $set: { needsManualReview: true } });

    logger.warn(
      { orderId: order._id.toString(), paymentId: payment._id.toString(), reason: diagnostic },
      'Ambiguous Razorpay order creation outcome; flagged for reconciliation'
    );

    throw new AppError(
      'PAYMENT_INITIATION_AMBIGUOUS',
      'Payment initiation timed out or encountered an ambiguous provider error and requires reconciliation',
      503
    );
  }

  if (!rzpOrder?.id || typeof rzpOrder.id !== 'string') {
    await Payment.updateOne(
      { _id: payment._id, initiationStatus: 'INITIATING', initiationLeaseToken: leaseToken },
      {
        $set: {
          initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION',
          initiationLeaseToken: null,
          initiationLeaseExpiresAt: null,
          initiationLastError: 'Provider returned malformed order response without id',
        },
      }
    );
    await Order.updateOne({ _id: order._id }, { $set: { needsManualReview: true } });
    throw new AppError(
      'PAYMENT_INITIATION_AMBIGUOUS',
      'Razorpay returned an ambiguous order response requiring reconciliation',
      502
    );
  }

  // Revalidate local order eligibility using a conditional WRITE on the Order document
  // so concurrent expiry or cancellation strictly serializes against initiation persistence.
  const dbSession = await mongoose.startSession();
  let outcome = null;
  try {
    await dbSession.withTransaction(async () => {
      const commitNow = new Date();
      const lockedOrder = await Order.findOneAndUpdate(
        {
          _id: order._id,
          paymentMethod: 'RAZORPAY',
          orderStatus: 'PENDING_PAYMENT',
          paymentStatus: { $in: ['PENDING', 'FAILED'] },
          reservationStatus: 'RESERVED',
          reservationExpiresAt: { $gt: commitNow },
        },
        { $set: { updatedAt: commitNow } },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!lockedOrder) {
        // Order expired or changed state while provider request was in flight
        const freshOrder = await Order.findById(order._id).session(dbSession).lean();
        const recordedOrphan = await Payment.findOneAndUpdate(
          {
            _id: payment._id,
            initiationStatus: 'INITIATING',
            initiationLeaseToken: leaseToken,
          },
          {
            $set: {
              initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION',
              initiationLeaseToken: null,
              initiationLeaseExpiresAt: null,
              initiationLastError: 'Order became ineligible while provider order creation was in flight',
            },
            $addToSet: { orphanProviderOrderIds: rzpOrder.id },
          },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!recordedOrphan) {
          // Lease was already lost; still preserve orphan ID without touching accepted state
          await Payment.updateOne(
            { _id: payment._id },
            { $addToSet: { orphanProviderOrderIds: rzpOrder.id } },
            { session: dbSession }
          );
        }

        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );

        outcome = { type: 'order_ineligible', freshOrder };
        return;
      }

      const persisted = await Payment.findOneAndUpdate(
        {
          _id: payment._id,
          initiationStatus: 'INITIATING',
          initiationLeaseToken: leaseToken,
          razorpayOrderId: { $exists: false },
        },
        {
          $set: {
            razorpayOrderId: rzpOrder.id,
            status: 'PENDING',
            initiationStatus: 'CREATED',
            initiationLeaseToken: null,
            initiationLeaseExpiresAt: null,
            initiationLastError: null,
          },
        },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!persisted) {
        // Stale lease holder: preserve orphaned provider order ID and never overwrite winner
        await Payment.updateOne(
          { _id: payment._id },
          { $addToSet: { orphanProviderOrderIds: rzpOrder.id } },
          { session: dbSession }
        );
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        outcome = { type: 'lease_lost' };
        return;
      }

      outcome = { type: 'accepted', payment: persisted };
    });
  } finally {
    await dbSession.endSession();
  }

  if (outcome.type === 'order_ineligible') {
    logger.warn(
      { orderId: order._id.toString(), orphanRazorpayOrderId: rzpOrder.id },
      'Order became ineligible during Razorpay order creation; recorded orphan for reconciliation'
    );
    assertOrderEligibility(outcome.freshOrder || order);
    throw new AppError(
      'INVALID_ORDER_STATE',
      'Order is no longer eligible for payment initiation',
      409
    );
  }

  if (outcome.type === 'lease_lost') {
    logger.warn(
      { orderId: order._id.toString(), orphanRazorpayOrderId: rzpOrder.id },
      'Stale initiation lease holder fenced out; recorded orphan provider order ID'
    );
    throw new AppError(
      'PAYMENT_INITIATION_LEASE_LOST',
      'Payment initiation lease expired before result could be persisted; please retry',
      409
    );
  }

  return {
    orderId: order._id.toString(),
    orderNumber: order.orderNumber,
    razorpayOrderId: outcome.payment.razorpayOrderId,
    amountPaise: order.totalPaise,
    currency: 'INR',
    keyId: env.RAZORPAY_KEY_ID,
    reused: false,
  };
}

/**
 * Verifies the Razorpay Checkout signature returned by the browser.
 * IMPORTANT: Browser verification is a UX confirmation signal ONLY and is NOT
 * a substitute for authoritative Razorpay webhook processing (Phase 3B.2).
 * It never marks an order PAID or commits inventory directly.
 */
export async function verifyRazorpayPayment(
  {
    orderId,
    orderNumber,
    guestToken,
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
  },
  authUser = null
) {
  const order = await loadAuthorizedOrder({ orderId, orderNumber, guestToken }, authUser);

  if (order.paymentMethod !== 'RAZORPAY') {
    throw new AppError(
      'INVALID_PAYMENT_METHOD',
      'Razorpay verification is only allowed for RAZORPAY orders',
      400
    );
  }

  const payment = await Payment.findOne({ orderId: order._id, provider: 'RAZORPAY' }).lean();
  if (!payment || !payment.razorpayOrderId) {
    throw new AppError(
      'PAYMENT_NOT_INITIATED',
      'No Razorpay order exists for this local order',
      400
    );
  }

  if (payment.razorpayOrderId !== razorpayOrderId) {
    throw new AppError(
      'RAZORPAY_ORDER_MISMATCH',
      'Provided razorpayOrderId does not match this order',
      400
    );
  }

  const signatureValid = verifyRazorpayCheckoutSignature(
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature
  );
  if (!signatureValid) {
    throw new AppError(
      'INVALID_PAYMENT_SIGNATURE',
      'Payment signature verification failed',
      400
    );
  }

  if (order.paymentStatus === 'PAID' && order.reservationStatus === 'COMMITTED') {
    if (payment.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId) {
      throw new AppError(
        'PAYMENT_ID_CONFLICT',
        'A different Razorpay payment ID is already recorded for this order',
        409
      );
    }
    return {
      verified: true,
      awaitingWebhook: false,
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      reservationStatus: order.reservationStatus,
      needsManualReview: Boolean(order.needsManualReview),
    };
  }

  const dbSession = await mongoose.startSession();
  let finalOrder = order;
  try {
    await dbSession.withTransaction(async () => {
      // Atomically assign razorpayPaymentId; check result so losing concurrent requests get 409
      const updatedPayment = await Payment.findOneAndUpdate(
        {
          _id: payment._id,
          $or: [
            { razorpayPaymentId: { $exists: false } },
            { razorpayPaymentId: null },
            { razorpayPaymentId },
          ],
        },
        { $set: { razorpayPaymentId } },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!updatedPayment) {
        throw new AppError(
          'PAYMENT_ID_CONFLICT',
          'A different Razorpay payment ID is already recorded for this order',
          409
        );
      }

      if (order.orderStatus === 'EXPIRED' || order.reservationStatus === 'EXPIRED') {
        finalOrder = await Order.findOneAndUpdate(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { returnDocument: 'after', session: dbSession }
        ).lean();
      }
    });
  } finally {
    await dbSession.endSession();
  }

  return {
    verified: true,
    awaitingWebhook: true,
    orderId: finalOrder._id.toString(),
    orderNumber: finalOrder.orderNumber,
    orderStatus: finalOrder.orderStatus,
    paymentStatus: finalOrder.paymentStatus,
    reservationStatus: finalOrder.reservationStatus,
    needsManualReview: Boolean(finalOrder.needsManualReview),
  };
}
