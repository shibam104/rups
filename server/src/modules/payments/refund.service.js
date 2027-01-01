import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { getRazorpayClient } from '../../config/razorpay.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { Order } from '../orders/order.model.js';
import {
  buildOrderTemplateData,
  enqueueNotification,
} from '../notifications/notification.service.js';
import { Payment } from './payment.model.js';

function isDefiniteProviderRejection(err) {
  const status = err?.statusCode ?? err?.status ?? err?.error?.http_status_code;
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  );
}

function safeProviderError(err, fallback = 'Refund provider error') {
  const raw = err?.error?.description || err?.message || err?.code || fallback;
  return String(raw).slice(0, 300);
}

function formatRefundResponse({ order, payment, target, orphan = null }) {
  if (target === 'ORPHAN' && orphan) {
    return {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      orderPaymentStatus: order.paymentStatus,
      refundTarget: 'ORPHAN',
      razorpayOrderId: orphan.razorpayOrderId,
      razorpayPaymentId: orphan.razorpayPaymentId,
      amountPaise: orphan.amountPaise,
      currency: orphan.currency,
      refundStatus: orphan.refundStatus,
      razorpayRefundId: orphan.razorpayRefundId || null,
      refundIdempotencyKey: orphan.refundIdempotencyKey || null,
      refundAttemptCount: orphan.refundAttemptCount || 0,
      refundFailureReason: orphan.refundFailureReason || null,
    };
  }

  return {
    orderId: order._id.toString(),
    orderNumber: order.orderNumber,
    orderPaymentStatus: order.paymentStatus,
    refundTarget: 'ACCEPTED',
    razorpayOrderId: payment.razorpayOrderId || null,
    razorpayPaymentId: payment.razorpayPaymentId || null,
    amountPaise: payment.amountPaise,
    currency: payment.currency,
    refundStatus: payment.refundStatus,
    razorpayRefundId: payment.razorpayRefundId || null,
    refundIdempotencyKey: payment.refundIdempotencyKey || null,
    refundAttemptCount: payment.refundAttemptCount || 0,
    refundFailureReason: payment.refundFailureReason || null,
  };
}

function validateRefundProviderResponse(result, expectedPaymentId, expectedAmountPaise) {
  if (!result || typeof result.id !== 'string' || result.id.trim().length === 0) {
    return { valid: false, reason: 'Missing refund id in provider response' };
  }
  if (typeof result.payment_id !== 'string' || result.payment_id !== expectedPaymentId) {
    return { valid: false, reason: 'Provider refund payment_id missing or mismatch' };
  }
  if (!Number.isInteger(result.amount) || result.amount !== expectedAmountPaise) {
    return { valid: false, reason: 'Provider refund amount missing or mismatch' };
  }
  if (result.currency !== 'INR') {
    return { valid: false, reason: 'Provider refund currency missing or mismatch' };
  }
  return { valid: true, refundId: result.id.trim() };
}

function resolveRefundActorId(adminUser) {
  const rawId = adminUser?.id;
  if (rawId === undefined || rawId === null) {
    throw new AppError(
      'AUTH_INVALID_USER',
      'Authenticated administrator identifier is required to initiate a refund',
      401
    );
  }
  const idString = typeof rawId === 'string' ? rawId : rawId.toString?.();
  if (!idString || !/^[a-f0-9]{24}$/i.test(idString)) {
    throw new AppError(
      'AUTH_INVALID_USER',
      'Authenticated administrator identifier is invalid',
      401
    );
  }
  return new mongoose.Types.ObjectId(idString);
}

/**
 * Initiates a full refund for either the accepted Razorpay payment on an order
 * or a specific captured orphan payment (`orphanOrderId` + `orphanPaymentId`).
 *
 * Durability & safety contract:
 * 1. Persists REQUESTED state + unique refundIdempotencyKey inside a MongoDB transaction
 *    BEFORE calling Razorpay.
 * 2. Calls razorpay.payments.refund() strictly OUTSIDE any MongoDB transaction.
 * 3. Updates provider result conditionally on refundIdempotencyKey + REQUESTED so
 *    concurrent webhooks/reconcilers cannot be regressed.
 * 4. Never assumes Razorpay provider-side idempotency from receipt/notes.
 * 5. Never mutates accepted payment identifiers/refundStatus when refunding an orphan.
 * 6. Never restocks inventory or changes orderStatus/reservationStatus.
 */
export async function initiateAdminRefund(
  {
    orderId,
    reason,
    orphanOrderId = null,
    orphanPaymentId = null,
    confirmRetryAfterReconciliation = false,
  },
  adminUser
) {
  const actorId = resolveRefundActorId(adminUser);
  const isOrphan = Boolean(orphanOrderId && orphanPaymentId);
  const refundIdempotencyKey = crypto.randomUUID();
  const now = new Date();

  let claimedOrder = null;
  let claimedPayment = null;
  let targetRazorpayPaymentId = null;
  let targetAmountPaise = null;

  // Transaction 1: Verify eligibility and durably claim REQUESTED state BEFORE external call
  const tx1 = await mongoose.startSession();
  try {
    await tx1.withTransaction(async () => {
      const order = await Order.findById(orderId).session(tx1).lean();
      if (!order) {
        throw new AppError('ORDER_NOT_FOUND', 'Order not found', 404);
      }
      if (order.paymentMethod !== 'RAZORPAY') {
        throw new AppError(
          'INVALID_PAYMENT_METHOD',
          'Only Razorpay orders can be refunded through Razorpay',
          400
        );
      }

      const payment = await Payment.findOne({ orderId: order._id, provider: 'RAZORPAY' })
        .sort({ createdAt: -1 })
        .session(tx1)
        .lean();

      if (!payment) {
        throw new AppError('PAYMENT_NOT_FOUND', 'No Razorpay payment record found for order', 404);
      }

      if (isOrphan) {
        const orphan = (payment.orphanPaymentDetails || []).find(
          (d) => d.razorpayOrderId === orphanOrderId && d.razorpayPaymentId === orphanPaymentId
        );
        if (!orphan) {
          throw new AppError(
            'ORPHAN_PAYMENT_NOT_FOUND',
            'Matching orphan payment not found for this order',
            404
          );
        }
        if (orphan.status !== 'captured') {
          throw new AppError(
            'PAYMENT_NOT_REFUNDABLE',
            'Only captured orphan payments can be refunded',
            409
          );
        }
        if (orphan.razorpayRefundId) {
          throw new AppError(
            'REFUND_ALREADY_INITIATED',
            'A provider refund has already been created for this orphan payment',
            409
          );
        }
        if (orphan.refundStatus === 'PROCESSED') {
          throw new AppError(
            'PAYMENT_ALREADY_REFUNDED',
            'Orphan payment has already been refunded',
            409
          );
        }
        if (orphan.refundStatus === 'REQUESTED' || orphan.refundStatus === 'PROCESSING') {
          throw new AppError(
            'REFUND_ALREADY_IN_PROGRESS',
            'A refund request is already in progress for this orphan payment',
            409
          );
        }

        const isRetryFromUnknown = orphan.refundStatus === 'UNKNOWN_PENDING_RECONCILIATION';
        if (isRetryFromUnknown) {
          if (!confirmRetryAfterReconciliation || !orphan.refundLastCheckedAt) {
            throw new AppError(
              'REFUND_PENDING_RECONCILIATION',
              'Previous orphan refund outcome is unknown. Run reconciliation and pass confirmRetryAfterReconciliation=true to retry explicitly',
              409
            );
          }
        } else if (!['PENDING_REVIEW', 'FAILED'].includes(orphan.refundStatus)) {
          throw new AppError(
            'REFUND_NOT_ELIGIBLE',
            `Orphan payment in refund status ${orphan.refundStatus} is not eligible for refund`,
            409
          );
        }

        const updatedPay = await Payment.findOneAndUpdate(
          {
            _id: payment._id,
            orphanPaymentDetails: {
              $elemMatch: {
                razorpayOrderId: orphanOrderId,
                razorpayPaymentId: orphanPaymentId,
                status: 'captured',
                refundStatus: orphan.refundStatus,
                razorpayRefundId: { $exists: false },
              },
            },
          },
          {
            $set: {
              'orphanPaymentDetails.$.refundStatus': 'REQUESTED',
              'orphanPaymentDetails.$.refundIdempotencyKey': refundIdempotencyKey,
              'orphanPaymentDetails.$.refundRequestedAt': now,
              'orphanPaymentDetails.$.refundRequestedBy': actorId,
              'orphanPaymentDetails.$.refundReason': reason,
              'orphanPaymentDetails.$.refundFailureReason': null,
            },
            $inc: { 'orphanPaymentDetails.$.refundAttemptCount': 1 },
          },
          { returnDocument: 'after', session: tx1 }
        ).lean();

        if (!updatedPay) {
          throw new AppError(
            'REFUND_ALREADY_IN_PROGRESS',
            'Concurrent refund request detected for this orphan payment',
            409
          );
        }

        claimedOrder = order;
        claimedPayment = updatedPay;
        targetRazorpayPaymentId = orphan.razorpayPaymentId;
        targetAmountPaise = orphan.amountPaise;

        await enqueueNotification(
          {
            idempotencyKey: `order:${order._id.toString()}:REFUND_INITIATED:${refundIdempotencyKey}`,
            eventType: 'REFUND_INITIATED',
            recipientEmail: order.customerSnapshot?.email,
            userId: order.userId || null,
            orderId: order._id,
            paymentRef: orphan.razorpayPaymentId,
            refundRef: refundIdempotencyKey,
            isOrphanRefund: true,
            templateData: buildOrderTemplateData(order, {
              amountPaise: orphan.amountPaise,
              refundTarget: 'ORPHAN',
              reason,
            }),
          },
          tx1
        );
        return;
      }

      // Accepted-payment refund eligibility checks
      if (payment.status === 'REFUNDED' || payment.refundStatus === 'PROCESSED') {
        throw new AppError('PAYMENT_ALREADY_REFUNDED', 'Payment has already been refunded', 409);
      }
      if (payment.status !== 'CAPTURED') {
        throw new AppError(
          'PAYMENT_NOT_REFUNDABLE',
          'Only captured Razorpay payments can be refunded',
          409
        );
      }
      if (!payment.razorpayPaymentId) {
        throw new AppError(
          'PAYMENT_NOT_REFUNDABLE',
          'Captured payment is missing a Razorpay payment ID',
          409
        );
      }
      if (payment.razorpayRefundId) {
        throw new AppError(
          'REFUND_ALREADY_INITIATED',
          'A provider refund has already been created for this payment',
          409
        );
      }
      if (payment.refundStatus === 'REQUESTED' || payment.refundStatus === 'PROCESSING') {
        throw new AppError(
          'REFUND_ALREADY_IN_PROGRESS',
          'A refund request is already in progress for this payment',
          409
        );
      }

      const isRetryFromUnknown = payment.refundStatus === 'UNKNOWN_PENDING_RECONCILIATION';
      if (isRetryFromUnknown) {
        if (!confirmRetryAfterReconciliation || !payment.refundLastCheckedAt) {
          throw new AppError(
            'REFUND_PENDING_RECONCILIATION',
            'Previous refund outcome is unknown. Run reconciliation and pass confirmRetryAfterReconciliation=true to retry explicitly',
            409
          );
        }
      } else if (!['NONE', 'FAILED'].includes(payment.refundStatus)) {
        throw new AppError(
          'REFUND_NOT_ELIGIBLE',
          `Payment in refund status ${payment.refundStatus} is not eligible for refund`,
          409
        );
      }

      const updatedPay = await Payment.findOneAndUpdate(
        {
          _id: payment._id,
          status: 'CAPTURED',
          refundStatus: payment.refundStatus,
          razorpayRefundId: { $exists: false },
        },
        {
          $set: {
            refundStatus: 'REQUESTED',
            refundIdempotencyKey,
            refundRequestedAt: now,
            refundRequestedBy: actorId,
            refundReason: reason,
            refundFailureReason: null,
          },
          $inc: { refundAttemptCount: 1 },
        },
        { returnDocument: 'after', session: tx1 }
      ).lean();

      if (!updatedPay) {
        throw new AppError(
          'REFUND_ALREADY_IN_PROGRESS',
          'Concurrent refund request detected for this payment',
          409
        );
      }

      const updatedOrder = await Order.findOneAndUpdate(
        { _id: order._id },
        { $set: { paymentStatus: 'REFUND_PENDING' } },
        { returnDocument: 'after', session: tx1 }
      ).lean();

      claimedOrder = updatedOrder;
      claimedPayment = updatedPay;
      targetRazorpayPaymentId = payment.razorpayPaymentId;
      targetAmountPaise = payment.amountPaise;

      await enqueueNotification(
        {
          idempotencyKey: `order:${updatedOrder._id.toString()}:REFUND_INITIATED:${refundIdempotencyKey}`,
          eventType: 'REFUND_INITIATED',
          recipientEmail: updatedOrder.customerSnapshot?.email,
          userId: updatedOrder.userId || null,
          orderId: updatedOrder._id,
          paymentRef: payment.razorpayPaymentId,
          refundRef: refundIdempotencyKey,
          isOrphanRefund: false,
          templateData: buildOrderTemplateData(updatedOrder, {
            amountPaise: payment.amountPaise,
            refundTarget: 'ACCEPTED',
            reason,
          }),
        },
        tx1
      );
    });
  } finally {
    await tx1.endSession();
  }

  // Step 2: Call Razorpay Refund API strictly OUTSIDE MongoDB transactions.
  // Note: receipt and notes.refundIdempotencyKey are correlation markers for reconciliation,
  // NOT a guaranteed provider-side idempotency mechanism.
  const razorpay = getRazorpayClient();
  let providerResult = null;
  let providerError = null;

  try {
    providerResult = await razorpay.payments.refund(targetRazorpayPaymentId, {
      amount: targetAmountPaise,
      receipt: refundIdempotencyKey,
      notes: {
        orderId: claimedOrder._id.toString(),
        orderNumber: claimedOrder.orderNumber,
        refundIdempotencyKey,
        refundTarget: isOrphan ? 'ORPHAN' : 'ACCEPTED',
      },
    });
  } catch (err) {
    providerError = err;
  }

  // Step 3: Persist provider outcome conditionally (never regress a webhook-finalized refund!)
  if (!providerError) {
    const check = validateRefundProviderResponse(
      providerResult,
      targetRazorpayPaymentId,
      targetAmountPaise
    );

    if (check.valid) {
      let finalOrder = claimedOrder;
      let finalPayment = claimedPayment;

      const tx2 = await mongoose.startSession();
      try {
        await tx2.withTransaction(async () => {
          if (isOrphan) {
            const p = await Payment.findOneAndUpdate(
              {
                _id: claimedPayment._id,
                orphanPaymentDetails: {
                  $elemMatch: {
                    razorpayOrderId: orphanOrderId,
                    razorpayPaymentId: orphanPaymentId,
                    refundStatus: 'REQUESTED',
                    refundIdempotencyKey,
                  },
                },
              },
              {
                $set: {
                  'orphanPaymentDetails.$.razorpayRefundId': check.refundId,
                  'orphanPaymentDetails.$.refundStatus': 'PROCESSING',
                  'orphanPaymentDetails.$.refundFailureReason': null,
                },
              },
              { returnDocument: 'after', session: tx2 }
            ).lean();
            finalPayment = p || (await Payment.findById(claimedPayment._id).session(tx2).lean());
          } else {
            const p = await Payment.findOneAndUpdate(
              {
                _id: claimedPayment._id,
                refundStatus: 'REQUESTED',
                refundIdempotencyKey,
              },
              {
                $set: {
                  razorpayRefundId: check.refundId,
                  refundStatus: 'PROCESSING',
                  refundFailureReason: null,
                },
              },
              { returnDocument: 'after', session: tx2 }
            ).lean();
            finalPayment = p || (await Payment.findById(claimedPayment._id).session(tx2).lean());
          }
          finalOrder = await Order.findById(claimedOrder._id).session(tx2).lean();
        });
      } finally {
        await tx2.endSession();
      }

      const orphanRecord = isOrphan
        ? (finalPayment.orphanPaymentDetails || []).find(
            (d) => d.razorpayOrderId === orphanOrderId && d.razorpayPaymentId === orphanPaymentId
          )
        : null;
      return formatRefundResponse({
        order: finalOrder,
        payment: finalPayment,
        target: isOrphan ? 'ORPHAN' : 'ACCEPTED',
        orphan: orphanRecord,
      });
    }

    // Malformed / mismatched provider response -> treat as ambiguous
    providerError = new Error(check.reason);
  }

  const definiteRejection = isDefiniteProviderRejection(providerError);
  const nextStatus = definiteRejection ? 'FAILED' : 'UNKNOWN_PENDING_RECONCILIATION';
  const diagnostic = safeProviderError(providerError);

  logger.warn(
    {
      orderId: claimedOrder._id.toString(),
      orderNumber: claimedOrder.orderNumber,
      refundTarget: isOrphan ? 'ORPHAN' : 'ACCEPTED',
      nextStatus,
      reason: diagnostic,
    },
    definiteRejection
      ? 'Razorpay rejected refund request definitively'
      : 'Razorpay refund outcome is ambiguous; manual review/reconciliation required'
  );

  const txFail = await mongoose.startSession();
  try {
    await txFail.withTransaction(async () => {
      if (isOrphan) {
        await Payment.updateOne(
          {
            _id: claimedPayment._id,
            orphanPaymentDetails: {
              $elemMatch: {
                razorpayOrderId: orphanOrderId,
                razorpayPaymentId: orphanPaymentId,
                refundStatus: 'REQUESTED',
                refundIdempotencyKey,
              },
            },
          },
          {
            $set: {
              'orphanPaymentDetails.$.refundStatus': nextStatus,
              'orphanPaymentDetails.$.refundFailureReason': diagnostic,
            },
          },
          { session: txFail }
        );
      } else {
        await Payment.updateOne(
          {
            _id: claimedPayment._id,
            refundStatus: 'REQUESTED',
            refundIdempotencyKey,
          },
          {
            $set: {
              refundStatus: nextStatus,
              refundFailureReason: diagnostic,
            },
          },
          { session: txFail }
        );
      }

      await Order.updateOne(
        { _id: claimedOrder._id },
        { $set: { needsManualReview: true } },
        { session: txFail }
      );

      // Enqueue REFUND_FAILED ONLY on definitive provider rejection (NEVER on ambiguous outcomes!)
      if (definiteRejection) {
        await enqueueNotification(
          {
            idempotencyKey: `order:${claimedOrder._id.toString()}:REFUND_FAILED:${refundIdempotencyKey}`,
            eventType: 'REFUND_FAILED',
            recipientEmail: claimedOrder.customerSnapshot?.email,
            userId: claimedOrder.userId || null,
            orderId: claimedOrder._id,
            paymentRef: targetRazorpayPaymentId,
            refundRef: refundIdempotencyKey,
            isOrphanRefund: isOrphan,
            templateData: buildOrderTemplateData(claimedOrder, {
              amountPaise: targetAmountPaise,
              refundTarget: isOrphan ? 'ORPHAN' : 'ACCEPTED',
              reason: diagnostic,
            }),
          },
          txFail
        );
      }
    });
  } finally {
    await txFail.endSession();
  }

  if (definiteRejection) {
    throw new AppError(
      'REFUND_PROVIDER_REJECTED',
      'Payment gateway rejected the refund request',
      502
    );
  }
  throw new AppError(
    'REFUND_OUTCOME_AMBIGUOUS',
    'Refund outcome could not be confirmed; marked for reconciliation without retrying',
    503
  );
}
