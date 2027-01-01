import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { getEnv } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { Order } from '../orders/order.model.js';
import {
  commitVariants,
  reallocateAndCommitVariants,
} from '../inventory/inventory.service.js';
import {
  buildOrderTemplateData,
  enqueueNotification,
} from '../notifications/notification.service.js';
import { Payment } from './payment.model.js';
import { WebhookEvent } from './webhookEvent.model.js';

export const WEBHOOK_LEASE_MS = 60_000;
export const MAX_WEBHOOK_ATTEMPTS = 5;

const SUPPORTED_EVENTS = new Set([
  'payment.authorized',
  'payment.captured',
  'payment.failed',
  'order.paid',
  'refund.processed',
]);

const webhookEnvelopeSchema = z.object({
  event: z.string().trim().min(1).max(100),
  account_id: z.string().trim().max(100).optional(),
  created_at: z.number().optional(),
  payload: z.record(z.unknown()),
});

/**
 * Verifies Razorpay Webhook signature against raw request bytes using
 * RAZORPAY_WEBHOOK_SECRET (strictly separate from checkout RAZORPAY_KEY_SECRET).
 */
export function verifyRazorpayWebhookSignature(rawBodyBuffer, signatureHeader) {
  if (!Buffer.isBuffer(rawBodyBuffer) || rawBodyBuffer.length === 0) {
    return false;
  }
  if (typeof signatureHeader !== 'string' || !/^[0-9a-f]{64}$/i.test(signatureHeader.trim())) {
    return false;
  }

  const env = getEnv();
  const expectedHex = crypto
    .createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBodyBuffer)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(signatureHeader.trim().toLowerCase(), 'hex');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Extracts only the minimal sanitized subset of fields needed for processing,
 * retries, and audit (no card/bank PII, secrets, or raw headers).
 */
function buildPayloadSummary(parsed) {
  const paymentEntity = parsed?.payload?.payment?.entity;
  const orderEntity = parsed?.payload?.order?.entity;

  const summary = {
    event: parsed.event,
    accountId: parsed.account_id || null,
    createdAt: parsed.created_at || null,
  };

  if (paymentEntity && typeof paymentEntity === 'object') {
    summary.payment = {
      id: typeof paymentEntity.id === 'string' ? paymentEntity.id : null,
      order_id: typeof paymentEntity.order_id === 'string' ? paymentEntity.order_id : null,
      amount: Number.isInteger(paymentEntity.amount) ? paymentEntity.amount : null,
      currency: typeof paymentEntity.currency === 'string' ? paymentEntity.currency : null,
      status: typeof paymentEntity.status === 'string' ? paymentEntity.status : null,
      method: typeof paymentEntity.method === 'string' ? paymentEntity.method : null,
      error_code:
        typeof paymentEntity.error_code === 'string' ? paymentEntity.error_code : null,
      error_description:
        typeof paymentEntity.error_description === 'string'
          ? paymentEntity.error_description.slice(0, 240)
          : null,
      captured_at: Number.isInteger(paymentEntity.captured_at)
        ? paymentEntity.captured_at
        : Number.isInteger(paymentEntity.created_at)
          ? paymentEntity.created_at
          : null,
    };
  }

  if (orderEntity && typeof orderEntity === 'object') {
    summary.order = {
      id: typeof orderEntity.id === 'string' ? orderEntity.id : null,
      amount: Number.isInteger(orderEntity.amount) ? orderEntity.amount : null,
      amount_paid: Number.isInteger(orderEntity.amount_paid) ? orderEntity.amount_paid : null,
      currency: typeof orderEntity.currency === 'string' ? orderEntity.currency : null,
      status: typeof orderEntity.status === 'string' ? orderEntity.status : null,
      receipt: typeof orderEntity.receipt === 'string' ? orderEntity.receipt : null,
    };
  }

  const refundEntity = parsed?.payload?.refund?.entity;
  if (refundEntity && typeof refundEntity === 'object') {
    summary.refund = {
      id: typeof refundEntity.id === 'string' ? refundEntity.id : null,
      payment_id: typeof refundEntity.payment_id === 'string' ? refundEntity.payment_id : null,
      amount: Number.isInteger(refundEntity.amount) ? refundEntity.amount : null,
      currency: typeof refundEntity.currency === 'string' ? refundEntity.currency : null,
      status: typeof refundEntity.status === 'string' ? refundEntity.status : null,
      receipt: typeof refundEntity.receipt === 'string' ? refundEntity.receipt : null,
      notes:
        refundEntity.notes &&
        typeof refundEntity.notes === 'object' &&
        typeof refundEntity.notes.refundIdempotencyKey === 'string'
          ? { refundIdempotencyKey: refundEntity.notes.refundIdempotencyKey.slice(0, 100) }
          : null,
      created_at: Number.isInteger(refundEntity.created_at) ? refundEntity.created_at : null,
    };
  }

  return summary;
}

function safeErrorSummary(err) {
  const raw = err?.message || err?.code || 'Webhook processing error';
  return String(raw).slice(0, 400);
}

/**
 * Fenced webhook completion update executed inside the SAME MongoDB transaction
 * as payment/order/inventory mutations. If another worker reclaimed the lease,
 * matches 0 docs and throws WEBHOOK_LEASE_LOST so the entire transaction rolls back.
 */
async function completeEventFenced(
  eventId,
  leaseToken,
  finalStatus,
  lastError,
  dbSession
) {
  const now = new Date();
  const updated = await WebhookEvent.findOneAndUpdate(
    { _id: eventId, processingStatus: 'PROCESSING', leaseToken },
    {
      $set: {
        processingStatus: finalStatus,
        processedAt: now,
        lastError: lastError ? String(lastError).slice(0, 500) : null,
        leaseToken: null,
        leaseExpiresAt: null,
        nextRetryAt: null,
      },
    },
    { returnDocument: 'after', session: dbSession }
  ).lean();

  if (!updated) {
    throw new AppError(
      'WEBHOOK_LEASE_LOST',
      'Webhook processing lease was lost before completion',
      409
    );
  }
  return updated;
}

/**
 * Marks a claimed webhook event as RETRYABLE_FAILED (with exponential backoff)
 * or DEAD_LETTER (after MAX_WEBHOOK_ATTEMPTS), strictly fenced by leaseToken.
 */
async function failEventFenced(eventDoc, leaseToken, err) {
  const now = new Date();
  const diagnostic = safeErrorSummary(err);
  const attempts = eventDoc.attemptCount || 1;
  const isDeadLetter = attempts >= MAX_WEBHOOK_ATTEMPTS;

  const backoffMs = Math.min(60_000 * Math.pow(2, Math.max(0, attempts - 1)), 30 * 60_000);
  const nextRetryAt = isDeadLetter ? null : new Date(now.getTime() + backoffMs);

  const updated = await WebhookEvent.findOneAndUpdate(
    { _id: eventDoc._id, processingStatus: 'PROCESSING', leaseToken },
    {
      $set: {
        processingStatus: isDeadLetter ? 'DEAD_LETTER' : 'RETRYABLE_FAILED',
        lastError: diagnostic,
        nextRetryAt,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    },
    { returnDocument: 'after' }
  ).lean();

  if (!updated) {
    logger.warn(
      { eventId: eventDoc.eventId, eventType: eventDoc.eventType },
      'Stale webhook worker failed after lease loss; state left untouched'
    );
    return { leaseLost: true, deadLetter: false };
  }

  if (isDeadLetter) {
    logger.error(
      { eventId: eventDoc.eventId, eventType: eventDoc.eventType, attemptCount: attempts, reason: diagnostic },
      'Webhook event moved to DEAD_LETTER after max attempts'
    );
  }

  return { leaseLost: false, deadLetter: isDeadLetter };
}

function extractEventIdentifiers(eventType, summary) {
  const p = summary.payment || {};
  const o = summary.order || {};
  const r = summary.refund || {};

  if (eventType === 'refund.processed') {
    return {
      razorpayOrderId: p.order_id || null,
      razorpayPaymentId: r.payment_id || p.id || null,
      razorpayRefundId: r.id || null,
      amount: r.amount ?? null,
      currency: r.currency || null,
      method: p.method || 'ONLINE',
      capturedAt: null,
      refundSummary: r,
      paymentSummary: p,
      orderSummary: o,
    };
  }

  const razorpayOrderId = p.order_id || o.id || null;
  const razorpayPaymentId = p.id || null;
  const amount =
    eventType === 'order.paid'
      ? (p.amount ?? o.amount_paid ?? o.amount ?? null)
      : (p.amount ?? null);
  const currency = p.currency || o.currency || null;
  const method = p.method || 'ONLINE';
  const capturedAt = p.captured_at ? new Date(p.captured_at * 1000) : new Date();

  return {
    razorpayOrderId,
    razorpayPaymentId,
    razorpayRefundId: null,
    amount,
    currency,
    method,
    capturedAt,
    refundSummary: r,
    paymentSummary: p,
    orderSummary: o,
  };
}

/**
 * Processes an already-claimed `webhook_events` document holding `leaseToken`.
 * Shared by live webhook delivery and the reconciliation job.
 * Performs ZERO external HTTP calls and ZERO parallel ops on a single DB session.
 */
export async function processClaimedWebhookEvent(eventDoc, leaseToken) {
  const eventType = eventDoc.eventType;
  const summary = eventDoc.payloadSummary || {};

  if (!SUPPORTED_EVENTS.has(eventType)) {
    const s = await mongoose.startSession();
    try {
      await s.withTransaction(async () => {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          `Unsupported event type: ${eventType}`,
          s
        );
      });
    } finally {
      await s.endSession();
    }
    return { status: 'IGNORED' };
  }

  const {
    razorpayOrderId,
    razorpayPaymentId,
    razorpayRefundId,
    amount,
    currency,
    method,
    capturedAt,
    refundSummary,
    paymentSummary,
  } = extractEventIdentifiers(eventType, summary);

  if (eventType === 'refund.processed') {
    return processRefundProcessedEvent(eventDoc, leaseToken, {
      razorpayRefundId,
      razorpayPaymentId,
      amount,
      currency,
      refundSummary,
    });
  }

  if (!razorpayOrderId) {
    const s = await mongoose.startSession();
    try {
      await s.withTransaction(async () => {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'Missing razorpay order_id in webhook payload',
          s
        );
      });
    } finally {
      await s.endSession();
    }
    return { status: 'IGNORED' };
  }

  // Handle late-payment-after-expiry separately so an out-of-stock failure rolls back
  // stock deduction cleanly before committing the REFUND_PENDING fallback transaction.
  if (eventType === 'payment.captured' || eventType === 'order.paid') {
    if (!razorpayPaymentId) {
      const s = await mongoose.startSession();
      try {
        await s.withTransaction(async () => {
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            'Missing razorpay payment id in capture event',
            s
          );
        });
      } finally {
        await s.endSession();
      }
      return { status: 'IGNORED' };
    }

    return processCaptureEvent(eventDoc, leaseToken, {
      razorpayOrderId,
      razorpayPaymentId,
      amount,
      currency,
      method,
      capturedAt,
    });
  }

  // payment.authorized / payment.failed
  const dbSession = await mongoose.startSession();
  let outcome = 'PROCESSED';

  try {
    await dbSession.withTransaction(async () => {
      const payment = await Payment.findOne({
        provider: 'RAZORPAY',
        $or: [{ razorpayOrderId }, { orphanProviderOrderIds: razorpayOrderId }],
      })
        .session(dbSession)
        .lean();

      if (!payment) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'No matching local payment record found',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      const order = await Order.findById(payment.orderId).session(dbSession).lean();
      if (!order) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'Associated local order not found',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      const isOrphanOrder = payment.razorpayOrderId !== razorpayOrderId;

      // Mandatory identity, amount & currency validation for payment.authorized and payment.failed
      if (!razorpayPaymentId || razorpayPaymentId.trim().length === 0) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'MISSING_PAYMENT_ID',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      if (!Number.isInteger(amount)) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'INVALID_OR_MISSING_AMOUNT',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      if (amount !== payment.amountPaise || amount !== order.totalPaise) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'AMOUNT_MISMATCH',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      if (currency !== 'INR') {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'CURRENCY_MISMATCH',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      if (isOrphanOrder) {
        await Payment.updateOne(
          {
            _id: payment._id,
            'orphanPaymentDetails.razorpayPaymentId': { $ne: razorpayPaymentId },
          },
          {
            $push: {
              orphanPaymentDetails: {
                razorpayOrderId,
                razorpayPaymentId,
                amountPaise: amount,
                currency,
                method,
                status: eventType === 'payment.authorized' ? 'authorized' : 'failed',
                refundStatus: 'NONE',
                capturedAt: null,
                recordedAt: new Date(),
              },
            },
          },
          { session: dbSession }
        );
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'PROCESSED',
          'ORPHAN_ORDER_EVENT_RECORDED',
          dbSession
        );
        return;
      }

      // Consistent payment-ID conflict protection across both payment.authorized and payment.failed
      if (payment.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'PAYMENT_ID_CONFLICT',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      // Guard against regressing a more advanced payment state
      if (['CAPTURED', 'REFUND_PENDING', 'REFUNDED'].includes(payment.status)) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          `Ignored stale ${eventType} for already ${payment.status} payment`,
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      const allowedStatuses =
        eventType === 'payment.authorized'
          ? ['CREATED', 'PENDING', 'FAILED']
          : ['CREATED', 'PENDING', 'AUTHORIZED'];
      const nextStatus = eventType === 'payment.authorized' ? 'AUTHORIZED' : 'FAILED';

      // Same-state, same-ID retry -> idempotent no-op
      if (payment.status === nextStatus && payment.razorpayPaymentId === razorpayPaymentId) {
        await completeEventFenced(eventDoc._id, leaseToken, 'PROCESSED', null, dbSession);
        return;
      }

      const updatedPayment = await Payment.findOneAndUpdate(
        {
          _id: payment._id,
          status: { $in: allowedStatuses },
          $or: [
            { razorpayPaymentId: { $exists: false } },
            { razorpayPaymentId: null },
            { razorpayPaymentId },
          ],
        },
        {
          $set: {
            status: nextStatus,
            method,
            razorpayPaymentId,
            ...(eventType === 'payment.authorized'
              ? { authorizedAt: payment.authorizedAt || new Date() }
              : {
                  failureCode: paymentSummary.error_code || null,
                  failureDescription: paymentSummary.error_description || 'Payment failed',
                }),
          },
        },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!updatedPayment) {
        const currentPayment = await Payment.findById(payment._id).session(dbSession).lean();
        if (currentPayment?.razorpayPaymentId && currentPayment.razorpayPaymentId !== razorpayPaymentId) {
          await Order.updateOne(
            { _id: order._id },
            { $set: { needsManualReview: true } },
            { session: dbSession }
          );
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            'PAYMENT_ID_CONFLICT',
            dbSession
          );
          outcome = 'IGNORED';
          return;
        }
        if (
          currentPayment &&
          ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'].includes(currentPayment.status)
        ) {
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            `Ignored stale ${eventType} for already ${currentPayment.status} payment`,
            dbSession
          );
          outcome = 'IGNORED';
          return;
        }
      }

      if (updatedPayment && eventType === 'payment.failed') {
        await enqueueNotification(
          {
            idempotencyKey: `order:${order._id.toString()}:PAYMENT_FAILED:${razorpayPaymentId}`,
            eventType: 'PAYMENT_FAILED',
            recipientEmail: order.customerSnapshot?.email,
            userId: order.userId || null,
            orderId: order._id,
            paymentRef: razorpayPaymentId,
            templateData: buildOrderTemplateData(order, {
              amountPaise: payment.amountPaise,
              reason: paymentSummary.error_description || 'Payment failed',
            }),
          },
          dbSession
        );
      }

      await completeEventFenced(eventDoc._id, leaseToken, 'PROCESSED', null, dbSession);
    });
  } finally {
    await dbSession.endSession();
  }

  return { status: outcome };
}

async function processCaptureEvent(
  eventDoc,
  leaseToken,
  { razorpayOrderId, razorpayPaymentId, amount, currency, method, capturedAt }
) {
  // Attempt 1: normal capture / cancel-refund / expired-reallocation
  let needExpiredRefundFallback = false;
  let outcome = 'PROCESSED';

  const dbSession = await mongoose.startSession();
  try {
    await dbSession.withTransaction(async () => {
      const payment = await Payment.findOne({
        provider: 'RAZORPAY',
        $or: [{ razorpayOrderId }, { orphanProviderOrderIds: razorpayOrderId }],
      })
        .session(dbSession)
        .lean();

      if (!payment) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'No matching local payment record found',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      const order = await Order.findById(payment.orderId).session(dbSession).lean();
      if (!order) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'Associated local order not found',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      // Amount & currency MUST match authoritative server values
      if (
        !Number.isInteger(amount) ||
        amount !== payment.amountPaise ||
        amount !== order.totalPaise
      ) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'AMOUNT_MISMATCH',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      if (currency !== 'INR') {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'CURRENCY_MISMATCH',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      // Orphan provider order ID: NEVER overwrite accepted razorpayOrderId or razorpayPaymentId!
      // Track orphan refund liability independently via orphanPaymentDetails[].refundStatus = 'PENDING_REVIEW'.
      if (payment.razorpayOrderId !== razorpayOrderId) {
        const pushRes = await Payment.updateOne(
          {
            _id: payment._id,
            'orphanPaymentDetails.razorpayPaymentId': { $ne: razorpayPaymentId },
          },
          {
            $push: {
              orphanPaymentDetails: {
                razorpayOrderId,
                razorpayPaymentId,
                amountPaise: amount,
                currency,
                method,
                status: 'captured',
                refundStatus: 'PENDING_REVIEW',
                capturedAt,
                recordedAt: new Date(),
              },
            },
          },
          { session: dbSession }
        );

        if (pushRes.matchedCount === 0) {
          // Entry already exists — upgrade authorized/failed entry to captured + PENDING_REVIEW without duplicating
          await Payment.updateOne(
            {
              _id: payment._id,
              orphanPaymentDetails: {
                $elemMatch: { razorpayPaymentId, status: { $ne: 'captured' } },
              },
            },
            {
              $set: {
                'orphanPaymentDetails.$.status': 'captured',
                'orphanPaymentDetails.$.refundStatus': 'PENDING_REVIEW',
                'orphanPaymentDetails.$.capturedAt': capturedAt,
              },
            },
            { session: dbSession }
          );
        }

        const orderUpdate = { needsManualReview: true };
        if (order.paymentStatus !== 'PAID' && order.paymentStatus !== 'REFUNDED') {
          orderUpdate.paymentStatus = 'REFUND_PENDING';
        }
        await Order.updateOne({ _id: order._id }, { $set: orderUpdate }, { session: dbSession });

        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'PROCESSED',
          'ORPHAN_ORDER_PAYMENT_CAPTURED_MANUAL_REVIEW',
          dbSession
        );
        return;
      }

      // Consistent payment-ID conflict guard across ALL payment statuses (including PENDING, AUTHORIZED, FAILED, CAPTURED, REFUND_PENDING, REFUNDED).
      // Orphan provider orders are already handled above so they never reach this check.
      if (payment.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'PAYMENT_ID_CONFLICT',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      // Domain-level idempotency: already captured / committed
      if (
        ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'].includes(payment.status) &&
        (order.paymentStatus === 'PAID' ||
          order.paymentStatus === 'REFUND_PENDING' ||
          order.paymentStatus === 'REFUNDED')
      ) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'PROCESSED',
          null,
          dbSession
        );
        return;
      }

      // Case 1: Normal eligible active order -> COMMIT_SALE once!
      if (
        order.orderStatus === 'PENDING_PAYMENT' &&
        order.reservationStatus === 'RESERVED' &&
        ['PENDING', 'FAILED'].includes(order.paymentStatus)
      ) {
        const updatedOrder = await Order.findOneAndUpdate(
          {
            _id: order._id,
            orderStatus: 'PENDING_PAYMENT',
            reservationStatus: 'RESERVED',
            paymentStatus: { $in: ['PENDING', 'FAILED'] },
          },
          {
            $set: {
              orderStatus: 'CONFIRMED',
              paymentStatus: 'PAID',
              reservationStatus: 'COMMITTED',
            },
          },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!updatedOrder) {
          throw new Error('ORDER_STATE_CHANGED_CONCURRENTLY');
        }

        await commitVariants(
          updatedOrder.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
          {
            orderId: updatedOrder._id,
            reason: `PAYMENT_CAPTURED_${updatedOrder.orderNumber}`,
            performedBy: null,
          },
          dbSession
        );

        const payRes = await Payment.updateOne(
          {
            _id: payment._id,
            $or: [
              { razorpayPaymentId: { $exists: false } },
              { razorpayPaymentId: null },
              { razorpayPaymentId },
            ],
          },
          {
            $set: {
              status: 'CAPTURED',
              method,
              razorpayPaymentId,
              capturedAt,
            },
          },
          { session: dbSession }
        );
        if (payRes.matchedCount === 0) {
          throw new AppError(
            'PAYMENT_ID_CONFLICT',
            'Accepted payment ID already assigned to a different payment attempt',
            409
          );
        }

        await enqueueNotification(
          {
            idempotencyKey: `order:${updatedOrder._id.toString()}:PAYMENT_SUCCEEDED:${razorpayPaymentId}`,
            eventType: 'PAYMENT_SUCCEEDED',
            recipientEmail: updatedOrder.customerSnapshot?.email,
            userId: updatedOrder.userId || null,
            orderId: updatedOrder._id,
            paymentRef: razorpayPaymentId,
            templateData: buildOrderTemplateData(updatedOrder, {
              amountPaise: payment.amountPaise,
            }),
          },
          dbSession
        );

        await completeEventFenced(eventDoc._id, leaseToken, 'PROCESSED', null, dbSession);
        return;
      }

      // Case 2: Locally CANCELLED order -> NEVER re-confirm or collect; REFUND_PENDING + manual review!
      if (order.orderStatus === 'CANCELLED') {
        await Order.updateOne(
          { _id: order._id, orderStatus: 'CANCELLED' },
          {
            $set: {
              paymentStatus: 'REFUND_PENDING',
              needsManualReview: true,
            },
          },
          { session: dbSession }
        );

        const payRes = await Payment.updateOne(
          {
            _id: payment._id,
            $or: [
              { razorpayPaymentId: { $exists: false } },
              { razorpayPaymentId: null },
              { razorpayPaymentId },
            ],
          },
          {
            $set: {
              status: 'CAPTURED',
              method,
              razorpayPaymentId,
              capturedAt,
            },
          },
          { session: dbSession }
        );
        if (payRes.matchedCount === 0) {
          throw new AppError(
            'PAYMENT_ID_CONFLICT',
            'Accepted payment ID already assigned to a different payment attempt',
            409
          );
        }

        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'PROCESSED',
          'LATE_PAYMENT_ON_CANCELLED_ORDER',
          dbSession
        );
        return;
      }

      // Case 3: EXPIRED reservation -> attempt atomic fresh stock reallocation & commit
      if (order.orderStatus === 'EXPIRED' && order.reservationStatus === 'EXPIRED') {
        try {
          await reallocateAndCommitVariants(
            order.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
            {
              orderId: order._id,
              reason: `LATE_PAYMENT_REALLOCATED_${order.orderNumber}`,
              performedBy: null,
            },
            dbSession
          );
        } catch (stockErr) {
          if (
            stockErr?.code === 'INSUFFICIENT_STOCK' ||
            stockErr?.code === 'VARIANT_UNAVAILABLE'
          ) {
            needExpiredRefundFallback = true;
            throw stockErr; // Abort tx 1 so zero partial stock changes persist
          }
          throw stockErr;
        }

        await Order.updateOne(
          { _id: order._id, orderStatus: 'EXPIRED', reservationStatus: 'EXPIRED' },
          {
            $set: {
              orderStatus: 'CONFIRMED',
              paymentStatus: 'PAID',
              reservationStatus: 'COMMITTED',
            },
          },
          { session: dbSession }
        );

        const payRes = await Payment.updateOne(
          {
            _id: payment._id,
            $or: [
              { razorpayPaymentId: { $exists: false } },
              { razorpayPaymentId: null },
              { razorpayPaymentId },
            ],
          },
          {
            $set: {
              status: 'CAPTURED',
              method,
              razorpayPaymentId,
              capturedAt,
            },
          },
          { session: dbSession }
        );
        if (payRes.matchedCount === 0) {
          throw new AppError(
            'PAYMENT_ID_CONFLICT',
            'Accepted payment ID already assigned to a different payment attempt',
            409
          );
        }

        await enqueueNotification(
          {
            idempotencyKey: `order:${order._id.toString()}:PAYMENT_SUCCEEDED:${razorpayPaymentId}`,
            eventType: 'PAYMENT_SUCCEEDED',
            recipientEmail: order.customerSnapshot?.email,
            userId: order.userId || null,
            orderId: order._id,
            paymentRef: razorpayPaymentId,
            templateData: buildOrderTemplateData(
              {
                ...order,
                orderStatus: 'CONFIRMED',
                paymentStatus: 'PAID',
              },
              { amountPaise: payment.amountPaise }
            ),
          },
          dbSession
        );

        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'PROCESSED',
          'LATE_PAYMENT_REALLOCATED',
          dbSession
        );
        return;
      }

      // Case 4: Unexpected state (e.g., COLLECTED or inconsistent reservation) -> flag manual review
      await Order.updateOne(
        { _id: order._id },
        { $set: { needsManualReview: true } },
        { session: dbSession }
      );
      await completeEventFenced(
        eventDoc._id,
        leaseToken,
        'IGNORED',
        `UNEXPECTED_ORDER_STATE_${order.orderStatus}`,
        dbSession
      );
      outcome = 'IGNORED';
    });
  } catch (err) {
    if (!needExpiredRefundFallback) {
      throw err;
    }
  } finally {
    await dbSession.endSession();
  }

  // Fallback Transaction 2: Expired order with insufficient stock -> preserve captured payment,
  // keep EXPIRED order/reservation, set paymentStatus: REFUND_PENDING + needsManualReview: true.
  if (needExpiredRefundFallback) {
    const fbSession = await mongoose.startSession();
    try {
      await fbSession.withTransaction(async () => {
        const payment = await Payment.findOne({
          provider: 'RAZORPAY',
          razorpayOrderId,
        })
          .session(fbSession)
          .lean();

        if (!payment) {
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            'No matching local payment found during expired fallback',
            fbSession
          );
          outcome = 'IGNORED';
          return;
        }

        if (payment.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId) {
          await Order.updateOne(
            { _id: payment.orderId },
            { $set: { needsManualReview: true } },
            { session: fbSession }
          );
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            'PAYMENT_ID_CONFLICT',
            fbSession
          );
          outcome = 'IGNORED';
          return;
        }

        await Order.updateOne(
          { _id: payment.orderId, orderStatus: 'EXPIRED' },
          {
            $set: {
              paymentStatus: 'REFUND_PENDING',
              needsManualReview: true,
            },
          },
          { session: fbSession }
        );

        const fbPayRes = await Payment.updateOne(
          {
            _id: payment._id,
            $or: [
              { razorpayPaymentId: { $exists: false } },
              { razorpayPaymentId: null },
              { razorpayPaymentId },
            ],
          },
          {
            $set: {
              status: 'CAPTURED',
              method,
              razorpayPaymentId,
              capturedAt,
            },
          },
          { session: fbSession }
        );
        if (fbPayRes.matchedCount === 0) {
          throw new AppError(
            'PAYMENT_ID_CONFLICT',
            'Accepted payment ID already assigned to a different payment attempt',
            409
          );
        }

        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'PROCESSED',
          'LATE_PAYMENT_EXPIRED_NO_STOCK_REFUND_PENDING',
          fbSession
        );
      });
    } finally {
      await fbSession.endSession();
    }
  }

  return { status: outcome };
}

/**
 * Handles Razorpay `refund.processed` webhook idempotently under lease-token fencing.
 * Resolves whether the refund belongs to an accepted payment OR an independent orphan
 * payment entry. Never mutates accepted payment/order refund state for an orphan refund,
 * and never releases or restocks inventory.
 */
async function processRefundProcessedEvent(
  eventDoc,
  leaseToken,
  { razorpayRefundId, razorpayPaymentId, amount, currency, refundSummary }
) {
  const dbSession = await mongoose.startSession();
  let outcome = 'PROCESSED';

  try {
    await dbSession.withTransaction(async () => {
      if (!razorpayRefundId || typeof razorpayRefundId !== 'string' || !razorpayRefundId.trim()) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'MISSING_REFUND_ID',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      if (!razorpayPaymentId || typeof razorpayPaymentId !== 'string' || !razorpayPaymentId.trim()) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'MISSING_PAYMENT_ID',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      const refundId = razorpayRefundId.trim();
      const paymentId = razorpayPaymentId.trim();

      // Resolve by refund ID first, then by payment ID (accepted or orphan)
      let payment = await Payment.findOne({
        provider: 'RAZORPAY',
        $or: [
          { razorpayRefundId: refundId },
          { 'orphanPaymentDetails.razorpayRefundId': refundId },
        ],
      })
        .session(dbSession)
        .lean();

      if (!payment) {
        payment = await Payment.findOne({
          provider: 'RAZORPAY',
          $or: [
            { razorpayPaymentId: paymentId },
            { 'orphanPaymentDetails.razorpayPaymentId': paymentId },
          ],
        })
          .session(dbSession)
          .lean();
      }

      if (!payment) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'UNKNOWN_REFUND_PAYMENT',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      const order = await Order.findById(payment.orderId).session(dbSession).lean();
      if (!order) {
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'ASSOCIATED_ORDER_NOT_FOUND',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      // Determine whether target is accepted payment or a specific orphan entry
      const matchingOrphan = (payment.orphanPaymentDetails || []).find(
        (d) => d.razorpayRefundId === refundId || d.razorpayPaymentId === paymentId
      );
      const isAcceptedMatch =
        payment.razorpayRefundId === refundId || payment.razorpayPaymentId === paymentId;
      const isOrphan = Boolean(matchingOrphan && !isAcceptedMatch);

      if (!isOrphan && !isAcceptedMatch) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'UNKNOWN_REFUND_PAYMENT',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      const expectedPaymentId = isOrphan
        ? matchingOrphan.razorpayPaymentId
        : payment.razorpayPaymentId;
      const expectedAmountPaise = isOrphan ? matchingOrphan.amountPaise : payment.amountPaise;
      const existingRefundId = isOrphan
        ? matchingOrphan.razorpayRefundId || null
        : payment.razorpayRefundId || null;
      const existingRefundStatus = isOrphan ? matchingOrphan.refundStatus : payment.refundStatus;
      const localKey = isOrphan
        ? matchingOrphan.refundIdempotencyKey || null
        : payment.refundIdempotencyKey || null;

      // Payment ID consistency check
      if (expectedPaymentId && expectedPaymentId !== paymentId) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'REFUND_PAYMENT_ID_MISMATCH',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      // Refund ID conflict check
      if (existingRefundId && existingRefundId !== refundId) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'REFUND_ID_CONFLICT',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      // Mandatory amount (integer, full refund) & currency (INR) checks
      if (!Number.isInteger(amount) || amount !== expectedAmountPaise) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'REFUND_AMOUNT_MISMATCH',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      if (currency !== 'INR') {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'REFUND_CURRENCY_MISMATCH',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      // Idempotent duplicate replay when already processed with the same refund ID
      if (existingRefundStatus === 'PROCESSED' && existingRefundId === refundId) {
        await completeEventFenced(eventDoc._id, leaseToken, 'PROCESSED', null, dbSession);
        return;
      }

      // If no local refund ID was saved yet (e.g., ambiguous timeout where webhook arrived first),
      // require correlation match against local refundIdempotencyKey before attaching.
      if (!existingRefundId) {
        const incomingMarker =
          refundSummary?.receipt || refundSummary?.notes?.refundIdempotencyKey || null;
        if (!localKey || !['REQUESTED', 'UNKNOWN_PENDING_RECONCILIATION'].includes(existingRefundStatus)) {
          await Order.updateOne(
            { _id: order._id },
            { $set: { needsManualReview: true } },
            { session: dbSession }
          );
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            'UNEXPECTED_REFUND_WEBHOOK',
            dbSession
          );
          outcome = 'IGNORED';
          return;
        }
        if (!incomingMarker) {
          await Order.updateOne(
            { _id: order._id },
            { $set: { needsManualReview: true } },
            { session: dbSession }
          );
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            'REFUND_CORRELATION_MISSING',
            dbSession
          );
          outcome = 'IGNORED';
          return;
        }
        const receiptOk = !refundSummary?.receipt || refundSummary.receipt === localKey;
        const notesOk =
          !refundSummary?.notes?.refundIdempotencyKey ||
          refundSummary.notes.refundIdempotencyKey === localKey;
        if (!receiptOk || !notesOk) {
          await Order.updateOne(
            { _id: order._id },
            { $set: { needsManualReview: true } },
            { session: dbSession }
          );
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            'REFUND_CORRELATION_MISMATCH',
            dbSession
          );
          outcome = 'IGNORED';
          return;
        }
      }

      const processedAt = refundSummary?.created_at
        ? new Date(refundSummary.created_at * 1000)
        : new Date();

      if (isOrphan) {
        // Update ONLY the matched orphan entry; never modify accepted payment or order paymentStatus!
        const updated = await Payment.findOneAndUpdate(
          {
            _id: payment._id,
            orphanPaymentDetails: {
              $elemMatch: {
                razorpayOrderId: matchingOrphan.razorpayOrderId,
                razorpayPaymentId: matchingOrphan.razorpayPaymentId,
                $or: [
                  { razorpayRefundId: { $exists: false } },
                  { razorpayRefundId: null },
                  { razorpayRefundId: refundId },
                ],
              },
            },
          },
          {
            $set: {
              'orphanPaymentDetails.$.razorpayRefundId': refundId,
              'orphanPaymentDetails.$.refundStatus': 'PROCESSED',
              'orphanPaymentDetails.$.refundProcessedAt': processedAt,
              'orphanPaymentDetails.$.refundFailureReason': null,
            },
          },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!updated) {
          await Order.updateOne(
            { _id: order._id },
            { $set: { needsManualReview: true } },
            { session: dbSession }
          );
          await completeEventFenced(
            eventDoc._id,
            leaseToken,
            'IGNORED',
            'REFUND_ID_CONFLICT',
            dbSession
          );
          outcome = 'IGNORED';
          return;
        }

        await enqueueNotification(
          {
            idempotencyKey: `order:${order._id.toString()}:REFUND_COMPLETED:${refundId}`,
            eventType: 'REFUND_COMPLETED',
            recipientEmail: order.customerSnapshot?.email,
            userId: order.userId || null,
            orderId: order._id,
            paymentRef: matchingOrphan.razorpayPaymentId,
            refundRef: refundId,
            isOrphanRefund: true,
            templateData: buildOrderTemplateData(order, {
              amountPaise: matchingOrphan.amountPaise,
              refundTarget: 'ORPHAN',
            }),
          },
          dbSession
        );

        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'PROCESSED',
          'ORPHAN_REFUND_PROCESSED',
          dbSession
        );
        return;
      }

      // Accepted payment refund finalized — never touch orderStatus, reservationStatus, or inventory!
      const updated = await Payment.findOneAndUpdate(
        {
          _id: payment._id,
          $or: [
            { razorpayRefundId: { $exists: false } },
            { razorpayRefundId: null },
            { razorpayRefundId: refundId },
          ],
        },
        {
          $set: {
            status: 'REFUNDED',
            razorpayRefundId: refundId,
            refundStatus: 'PROCESSED',
            refundProcessedAt: processedAt,
            refundFailureReason: null,
          },
        },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!updated) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { needsManualReview: true } },
          { session: dbSession }
        );
        await completeEventFenced(
          eventDoc._id,
          leaseToken,
          'IGNORED',
          'REFUND_ID_CONFLICT',
          dbSession
        );
        outcome = 'IGNORED';
        return;
      }

      await Order.updateOne(
        { _id: order._id },
        { $set: { paymentStatus: 'REFUNDED' } },
        { session: dbSession }
      );

      await enqueueNotification(
        {
          idempotencyKey: `order:${order._id.toString()}:REFUND_COMPLETED:${refundId}`,
          eventType: 'REFUND_COMPLETED',
          recipientEmail: order.customerSnapshot?.email,
          userId: order.userId || null,
          orderId: order._id,
          paymentRef: payment.razorpayPaymentId,
          refundRef: refundId,
          isOrphanRefund: false,
          templateData: buildOrderTemplateData(
            { ...order, paymentStatus: 'REFUNDED' },
            { amountPaise: payment.amountPaise, refundTarget: 'ACCEPTED' }
          ),
        },
        dbSession
      );

      await completeEventFenced(eventDoc._id, leaseToken, 'PROCESSED', null, dbSession);
    });
  } finally {
    await dbSession.endSession();
  }

  return { status: outcome };
}

/**
 * Entry point for HTTP POST /api/v1/webhooks/razorpay.
 * Verifies raw-body HMAC signature, durably claims the event with a fenced leaseToken,
 * processes payment state transitions, and returns the HTTP status code to send back to Razorpay.
 */
export async function handleRazorpayWebhook({ rawBodyBuffer, signatureHeader, eventIdHeader }) {
  // 1. Verify HMAC-SHA256 against exact raw request bytes BEFORE parsing or mutating state
  if (!verifyRazorpayWebhookSignature(rawBodyBuffer, signatureHeader)) {
    throw new AppError('INVALID_WEBHOOK_SIGNATURE', 'Invalid Razorpay webhook signature', 401);
  }

  // 2. Require x-razorpay-event-id header
  if (!eventIdHeader || typeof eventIdHeader !== 'string' || eventIdHeader.trim().length === 0) {
    throw new AppError('MISSING_EVENT_ID', 'x-razorpay-event-id header is required', 400);
  }
  const eventId = eventIdHeader.trim().slice(0, 200);

  // 3. Parse and validate JSON payload
  let parsedJson;
  try {
    parsedJson = JSON.parse(rawBodyBuffer.toString('utf8'));
  } catch {
    throw new AppError('INVALID_JSON', 'Malformed JSON webhook payload', 400);
  }

  const validated = webhookEnvelopeSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new AppError('INVALID_WEBHOOK_PAYLOAD', 'Webhook payload structure is invalid', 400);
  }

  const summary = buildPayloadSummary(validated.data);
  const { razorpayOrderId, razorpayPaymentId, razorpayRefundId } = extractEventIdentifiers(
    validated.data.event,
    summary
  );

  // 4. Durable event receipt & fenced lease claim
  const now = new Date();
  const leaseToken = crypto.randomUUID();
  const leaseExpiresAt = new Date(now.getTime() + WEBHOOK_LEASE_MS);
  let claimedDoc = null;

  try {
    claimedDoc = await WebhookEvent.create({
      provider: 'RAZORPAY',
      eventId,
      eventType: validated.data.event,
      razorpayOrderId,
      razorpayPaymentId,
      ...(razorpayRefundId ? { razorpayRefundId } : {}),
      payloadSummary: summary,
      processingStatus: 'PROCESSING',
      attemptCount: 1,
      leaseToken,
      lockedAt: now,
      leaseExpiresAt,
    });
    claimedDoc = claimedDoc.toObject();
  } catch (err) {
    if (err?.code !== 11000) {
      // Receipt could NOT be durably persisted -> DO NOT acknowledge 200!
      throw err;
    }

    const existing = await WebhookEvent.findOne({ provider: 'RAZORPAY', eventId }).lean();
    if (!existing) {
      return { httpStatus: 503, body: { received: false, status: 'RETRY' } };
    }

    if (['PROCESSED', 'IGNORED', 'DEAD_LETTER'].includes(existing.processingStatus)) {
      return {
        httpStatus: 200,
        body: { received: true, duplicate: true, status: existing.processingStatus },
      };
    }

    if (
      existing.processingStatus === 'PROCESSING' &&
      existing.leaseExpiresAt &&
      existing.leaseExpiresAt > now
    ) {
      return {
        httpStatus: 503,
        body: { received: false, duplicate: true, status: 'IN_PROGRESS' },
      };
    }

    // Reclaim RECEIVED, due RETRYABLE_FAILED, or stale PROCESSING lease with a NEW leaseToken
    claimedDoc = await WebhookEvent.findOneAndUpdate(
      {
        _id: existing._id,
        $or: [
          { processingStatus: 'RECEIVED' },
          {
            processingStatus: 'RETRYABLE_FAILED',
            $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
          },
          { processingStatus: 'PROCESSING', leaseExpiresAt: { $lte: now } },
        ],
      },
      {
        $set: {
          processingStatus: 'PROCESSING',
          leaseToken,
          lockedAt: now,
          leaseExpiresAt,
        },
        $inc: { attemptCount: 1 },
      },
      { returnDocument: 'after' }
    ).lean();

    if (!claimedDoc) {
      return {
        httpStatus: 503,
        body: { received: false, duplicate: true, status: 'IN_PROGRESS' },
      };
    }
  }

  // 5. Process event with fenced completion or retryable failure
  try {
    const result = await processClaimedWebhookEvent(claimedDoc, leaseToken);
    return {
      httpStatus: 200,
      body: { received: true, status: result.status, eventId },
    };
  } catch (err) {
    if (err?.code === 'WEBHOOK_LEASE_LOST') {
      return {
        httpStatus: 503,
        body: { received: false, status: 'LEASE_LOST', eventId },
      };
    }
    const failOutcome = await failEventFenced(claimedDoc, leaseToken, err);
    if (failOutcome.deadLetter) {
      return {
        httpStatus: 200,
        body: { received: true, status: 'DEAD_LETTER', eventId },
      };
    }
    return {
      httpStatus: 503,
      body: { received: false, status: 'RETRYABLE_FAILED', eventId },
    };
  }
}

/**
 * Helper exported for tests & reconciliation: atomically reclaim one eligible webhook event.
 */
export async function claimNextWebhookEvent(eventId, now = new Date()) {
  const leaseToken = crypto.randomUUID();
  const leaseExpiresAt = new Date(now.getTime() + WEBHOOK_LEASE_MS);
  const doc = await WebhookEvent.findOneAndUpdate(
    {
      _id: eventId,
      $or: [
        { processingStatus: 'RECEIVED' },
        {
          processingStatus: 'RETRYABLE_FAILED',
          $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
        },
        { processingStatus: 'PROCESSING', leaseExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        processingStatus: 'PROCESSING',
        leaseToken,
        lockedAt: now,
        leaseExpiresAt,
      },
      $inc: { attemptCount: 1 },
    },
    { returnDocument: 'after' }
  ).lean();

  return doc ? { doc, leaseToken } : null;
}

export { failEventFenced };
