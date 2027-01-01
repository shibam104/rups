import mongoose from 'mongoose';
import { logger } from '../config/logger.js';
import { getRazorpayClient } from '../config/razorpay.js';
import { Order } from '../modules/orders/order.model.js';
import { Payment } from '../modules/payments/payment.model.js';
import {
  buildOrderTemplateData,
  enqueueNotification,
} from '../modules/notifications/notification.service.js';
import { WebhookEvent } from '../modules/payments/webhookEvent.model.js';
import {
  claimNextWebhookEvent,
  failEventFenced,
  processClaimedWebhookEvent,
} from '../modules/payments/webhook.service.js';

/**
 * 1. Sweeps RECEIVED, due RETRYABLE_FAILED, and stale PROCESSING webhook events
 *    using the exact same fenced leaseToken reclaim flow as live deliveries.
 */
export async function reconcileWebhookEvents({ batchSize = 25, now = new Date() } = {}) {
  const candidates = await WebhookEvent.find({
    $or: [
      { processingStatus: 'RECEIVED' },
      {
        processingStatus: 'RETRYABLE_FAILED',
        $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
      },
      { processingStatus: 'PROCESSING', leaseExpiresAt: { $lte: now } },
    ],
  })
    .select('_id')
    .sort({ createdAt: 1 })
    .limit(batchSize)
    .lean();

  let processedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const candidate of candidates) {
    const claimed = await claimNextWebhookEvent(candidate._id, now);
    if (!claimed) {
      skippedCount += 1;
      continue;
    }

    try {
      await processClaimedWebhookEvent(claimed.doc, claimed.leaseToken);
      processedCount += 1;
    } catch (err) {
      await failEventFenced(claimed.doc, claimed.leaseToken, err);
      failedCount += 1;
    }
  }

  return { scanned: candidates.length, processedCount, skippedCount, failedCount };
}

export const RECONCILE_ORDERS_PAGE_SIZE = 100;
export const RECONCILE_ORDERS_MAX_PAGES = 10;

/**
 * 2. Reconciles UNKNOWN_PENDING_RECONCILIATION payment initiations using bounded
 *    pagination over the verified Razorpay SDK method `orders.all({ receipt, count, skip })`
 *    OUTSIDE any MongoDB transaction.
 *    Never blindly creates a replacement provider order and never clears unrelated manual-review flags.
 */
export async function reconcileAmbiguousInitiations({
  batchSize = 20,
  now = new Date(),
  pageSize = RECONCILE_ORDERS_PAGE_SIZE,
  maxPages = RECONCILE_ORDERS_MAX_PAGES,
} = {}) {
  const candidates = await Payment.find({
    provider: 'RAZORPAY',
    initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION',
    razorpayOrderId: { $exists: false },
  })
    .sort({ updatedAt: 1 })
    .limit(batchSize)
    .lean();

  const razorpay = getRazorpayClient();
  let resolvedCount = 0;
  let manualReviewCount = 0;

  for (const payment of candidates) {
    const order = await Order.findById(payment.orderId).lean();
    if (!order) {
      manualReviewCount += 1;
      continue;
    }

    const uniqueMatches = new Map();
    let incomplete = false;
    let queryFailed = false;

    for (let page = 0; page < maxPages; page += 1) {
      let providerResponse;
      try {
        providerResponse = await razorpay.orders.all({
          receipt: order.orderNumber,
          count: pageSize,
          skip: page * pageSize,
        });
      } catch (err) {
        logger.warn(
          {
            paymentId: payment._id.toString(),
            orderNumber: order.orderNumber,
            page,
            err: err?.message,
          },
          'Failed to query Razorpay orders.all during initiation reconciliation'
        );
        queryFailed = true;
        break;
      }

      if (!Array.isArray(providerResponse?.items)) {
        incomplete = true;
        break;
      }

      const items = providerResponse.items;
      for (const o of items) {
        if (
          o &&
          typeof o.id === 'string' &&
          o.id.trim().length > 0 &&
          o.receipt === order.orderNumber &&
          Number.isInteger(o.amount) &&
          o.amount === order.totalPaise &&
          o.currency === 'INR'
        ) {
          uniqueMatches.set(o.id.trim(), o);
        }
      }

      if (uniqueMatches.size > 1) {
        // Ambiguous across pages — stop immediately and preserve manual review
        break;
      }

      if (items.length < pageSize) {
        // Exhausted all available pages
        break;
      }

      if (page === maxPages - 1) {
        // More pages may exist beyond bounded limit — cannot prove uniqueness
        incomplete = true;
      }
    }

    if (queryFailed || incomplete || uniqueMatches.size !== 1) {
      await Payment.updateOne(
        { _id: payment._id },
        { $set: { reconciliationLastCheckedAt: now } }
      );
      await Order.updateOne({ _id: order._id }, { $set: { needsManualReview: true } });
      manualReviewCount += 1;
      continue;
    }

    const [matchedOrderId] = uniqueMatches.keys();
    let txOutcome = null;
    const dbSession = await mongoose.startSession();
    try {
      await dbSession.withTransaction(async () => {
        txOutcome = null;
        const checkNow = new Date();
        // Do NOT clear needsManualReview — unrelated review warnings must remain intact.
        const eligibleOrder = await Order.findOneAndUpdate(
          {
            _id: order._id,
            paymentMethod: 'RAZORPAY',
            orderStatus: 'PENDING_PAYMENT',
            paymentStatus: { $in: ['PENDING', 'FAILED'] },
            reservationStatus: 'RESERVED',
            reservationExpiresAt: { $gt: checkNow },
          },
          { $set: { updatedAt: checkNow } },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!eligibleOrder) {
          // Order expired/cancelled — preserve matched ID as orphan for manual review
          await Payment.updateOne(
            { _id: payment._id },
            {
              $addToSet: { orphanProviderOrderIds: matchedOrderId },
              $set: { reconciliationLastCheckedAt: checkNow },
            },
            { session: dbSession }
          );
          await Order.updateOne(
            { _id: order._id },
            { $set: { needsManualReview: true } },
            { session: dbSession }
          );
          txOutcome = 'MANUAL_REVIEW';
          return;
        }

        const attached = await Payment.findOneAndUpdate(
          {
            _id: payment._id,
            initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION',
            razorpayOrderId: { $exists: false },
          },
          {
            $set: {
              razorpayOrderId: matchedOrderId,
              status: 'PENDING',
              initiationStatus: 'CREATED',
              initiationLeaseToken: null,
              initiationLeaseExpiresAt: null,
              initiationLastError: null,
              reconciliationLastCheckedAt: checkNow,
            },
            // Atomically remove the newly canonical ID from orphanProviderOrderIds
            // without disturbing unrelated orphan IDs.
            $pull: { orphanProviderOrderIds: matchedOrderId },
          },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        txOutcome = attached ? 'RESOLVED' : 'MANUAL_REVIEW';
      });
    } finally {
      await dbSession.endSession();
    }

    if (txOutcome === 'RESOLVED') {
      resolvedCount += 1;
    } else {
      manualReviewCount += 1;
    }
  }

  return { scanned: candidates.length, resolvedCount, manualReviewCount };
}

/**
 * 3. Reconciles payments with `orphanProviderOrderIds` using the verified Razorpay SDK
 *    method `orders.fetchPayments(orphanOrderId)` OUTSIDE any MongoDB transaction.
 *    Never overwrites the accepted `razorpayOrderId`.
 */
export async function reconcileOrphanProviderOrders({ batchSize = 20, now = new Date() } = {}) {
  const candidates = await Payment.find({
    provider: 'RAZORPAY',
    'orphanProviderOrderIds.0': { $exists: true },
  })
    .sort({ updatedAt: 1 })
    .limit(batchSize)
    .lean();

  const razorpay = getRazorpayClient();
  let capturedOrphansFound = 0;
  let manualReviewCount = 0;

  for (const payment of candidates) {
    const order = await Order.findById(payment.orderId).lean();
    if (!order) {
      manualReviewCount += 1;
      continue;
    }

    let foundCaptured = false;

    for (const orphanOrderId of payment.orphanProviderOrderIds || []) {
      let paymentsResp;
      try {
        paymentsResp = await razorpay.orders.fetchPayments(orphanOrderId);
      } catch (err) {
        logger.warn(
          { paymentId: payment._id.toString(), orphanOrderId, err: err?.message },
          'Failed to query Razorpay orders.fetchPayments for orphan order'
        );
        manualReviewCount += 1;
        continue;
      }

      const items = Array.isArray(paymentsResp?.items) ? paymentsResp.items : [];
      const capturedMatches = items.filter(
        (p) =>
          p &&
          typeof p.id === 'string' &&
          p.order_id === orphanOrderId &&
          p.status === 'captured' &&
          p.amount === order.totalPaise &&
          p.currency === 'INR'
      );

      for (const cap of capturedMatches) {
        foundCaptured = true;
        const capturedAt = cap.captured_at ? new Date(cap.captured_at * 1000) : new Date();
        const dbSession = await mongoose.startSession();
        try {
          await dbSession.withTransaction(async () => {
            const pushRes = await Payment.updateOne(
              {
                _id: payment._id,
                'orphanPaymentDetails.razorpayPaymentId': { $ne: cap.id },
              },
              {
                $push: {
                  orphanPaymentDetails: {
                    razorpayOrderId: orphanOrderId,
                    razorpayPaymentId: cap.id,
                    amountPaise: cap.amount,
                    currency: cap.currency,
                    method: cap.method || 'ONLINE',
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
              await Payment.updateOne(
                {
                  _id: payment._id,
                  orphanPaymentDetails: {
                    $elemMatch: { razorpayPaymentId: cap.id, status: { $ne: 'captured' } },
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

            const currentOrder = await Order.findById(order._id).session(dbSession).lean();
            if (currentOrder) {
              const orderPatch = { needsManualReview: true };
              if (
                currentOrder.paymentStatus !== 'PAID' &&
                currentOrder.paymentStatus !== 'REFUNDED'
              ) {
                orderPatch.paymentStatus = 'REFUND_PENDING';
              }
              await Order.updateOne(
                { _id: currentOrder._id },
                { $set: orderPatch },
                { session: dbSession }
              );
            }
          });
        } finally {
          await dbSession.endSession();
        }
        capturedOrphansFound += 1;
      }
    }

    await Payment.updateOne(
      { _id: payment._id },
      { $set: { reconciliationLastCheckedAt: now } }
    );
    if (!foundCaptured) {
      manualReviewCount += 1;
    }
  }

  return { scanned: candidates.length, capturedOrphansFound, manualReviewCount };
}

export const REFUND_STALE_REQUEST_MS = 2 * 60_000;

/**
 * 4. Reconciles pending/ambiguous refunds for BOTH accepted and orphan payments
 *    using bounded pagination over Razorpay SDK `payments.fetchMultipleRefund(paymentId, { count, skip })`
 *    OUTSIDE any MongoDB transaction.
 *    - Never blindly calls payments.refund().
 *    - Attaches a refund ID only when exactly one correlated match is established.
 *    - Flags manual review and preserves UNKNOWN_PENDING_RECONCILIATION on 0, >1,
 *      amount-only, incomplete, or errored provider results.
 */
export async function reconcileRefunds({
  batchSize = 20,
  now = new Date(),
  pageSize = RECONCILE_ORDERS_PAGE_SIZE,
  maxPages = RECONCILE_ORDERS_MAX_PAGES,
} = {}) {
  const activeStatuses = ['REQUESTED', 'UNKNOWN_PENDING_RECONCILIATION', 'PROCESSING'];
  const candidates = await Payment.find({
    provider: 'RAZORPAY',
    $or: [
      { refundStatus: { $in: activeStatuses } },
      { 'orphanPaymentDetails.refundStatus': { $in: activeStatuses } },
    ],
  })
    .sort({ updatedAt: 1 })
    .limit(batchSize)
    .lean();

  const targets = [];
  for (const payment of candidates) {
    if (activeStatuses.includes(payment.refundStatus) && payment.razorpayPaymentId) {
      targets.push({
        isOrphan: false,
        payment,
        razorpayPaymentId: payment.razorpayPaymentId,
        orphanOrderId: null,
        amountPaise: payment.amountPaise,
        localRefundId: payment.razorpayRefundId || null,
        localRefundStatus: payment.refundStatus,
        localKey: payment.refundIdempotencyKey || null,
        requestedAt: payment.refundRequestedAt || payment.updatedAt,
      });
    }
    for (const orphan of payment.orphanPaymentDetails || []) {
      if (activeStatuses.includes(orphan.refundStatus) && orphan.razorpayPaymentId) {
        targets.push({
          isOrphan: true,
          payment,
          razorpayPaymentId: orphan.razorpayPaymentId,
          orphanOrderId: orphan.razorpayOrderId,
          amountPaise: orphan.amountPaise,
          localRefundId: orphan.razorpayRefundId || null,
          localRefundStatus: orphan.refundStatus,
          localKey: orphan.refundIdempotencyKey || null,
          requestedAt: orphan.refundRequestedAt || orphan.recordedAt,
        });
      }
    }
  }

  const boundedTargets = targets.slice(0, batchSize);
  const razorpay = getRazorpayClient();
  let resolvedCount = 0;
  let manualReviewCount = 0;

  async function markCheckedOrManualReview(target, { promoteToUnknown = false, flagOrder = false, failureReason = null }) {
    const setFields = target.isOrphan
      ? { 'orphanPaymentDetails.$.refundLastCheckedAt': now }
      : { refundLastCheckedAt: now };
    if (promoteToUnknown) {
      setFields[target.isOrphan ? 'orphanPaymentDetails.$.refundStatus' : 'refundStatus'] =
        'UNKNOWN_PENDING_RECONCILIATION';
    }
    if (failureReason) {
      setFields[
        target.isOrphan ? 'orphanPaymentDetails.$.refundFailureReason' : 'refundFailureReason'
      ] = failureReason;
    }

    const filter = target.isOrphan
      ? {
          _id: target.payment._id,
          orphanPaymentDetails: {
            $elemMatch: {
              razorpayOrderId: target.orphanOrderId,
              razorpayPaymentId: target.razorpayPaymentId,
              refundStatus: target.localRefundStatus,
            },
          },
        }
      : {
          _id: target.payment._id,
          refundStatus: target.localRefundStatus,
        };

    await Payment.updateOne(filter, { $set: setFields });
    if (flagOrder) {
      await Order.updateOne(
        { _id: target.payment.orderId },
        { $set: { needsManualReview: true } }
      );
    }
  }

  for (const target of boundedTargets) {
    const allRefunds = new Map();
    let incomplete = false;
    let queryFailed = false;

    for (let page = 0; page < maxPages; page += 1) {
      let resp;
      try {
        resp = await razorpay.payments.fetchMultipleRefund(target.razorpayPaymentId, {
          count: pageSize,
          skip: page * pageSize,
        });
      } catch (err) {
        logger.warn(
          {
            paymentId: target.payment._id.toString(),
            refundTarget: target.isOrphan ? 'ORPHAN' : 'ACCEPTED',
            page,
            err: err?.message,
          },
          'Failed to query Razorpay fetchMultipleRefund during refund reconciliation'
        );
        queryFailed = true;
        break;
      }

      if (!Array.isArray(resp?.items)) {
        incomplete = true;
        break;
      }

      for (const r of resp.items) {
        if (r && typeof r.id === 'string' && r.id.trim().length > 0) {
          allRefunds.set(r.id.trim(), r);
        }
      }

      if (resp.items.length < pageSize) {
        break;
      }
      if (page === maxPages - 1) {
        incomplete = true;
      }
    }

    const isStaleRequested =
      target.localRefundStatus === 'REQUESTED' &&
      target.requestedAt &&
      now.getTime() - new Date(target.requestedAt).getTime() >= REFUND_STALE_REQUEST_MS;

    if (queryFailed || incomplete) {
      await markCheckedOrManualReview(target, {
        promoteToUnknown: isStaleRequested,
        flagOrder: true,
      });
      manualReviewCount += 1;
      continue;
    }

    const refunds = [...allRefunds.values()];
    let matched = null;

    if (target.localRefundId) {
      // Already attached refund ID -> require exact payment_id, amount, and INR currency
      const exact = refunds.filter(
        (r) =>
          r.id === target.localRefundId &&
          r.payment_id === target.razorpayPaymentId &&
          Number.isInteger(r.amount) &&
          r.amount === target.amountPaise &&
          r.currency === 'INR'
      );
      if (exact.length === 1) {
        matched = exact[0];
      } else {
        const hasInvalidMatch = refunds.some(
          (r) =>
            r.id === target.localRefundId &&
            (r.payment_id !== target.razorpayPaymentId ||
              !Number.isInteger(r.amount) ||
              r.amount !== target.amountPaise ||
              r.currency !== 'INR')
        );
        await markCheckedOrManualReview(target, {
          flagOrder: exact.length > 1 || hasInvalidMatch,
        });
        if (exact.length > 1 || hasInvalidMatch) {
          manualReviewCount += 1;
        }
        continue;
      }
    } else {
      // Unattached refund ID (REQUESTED / UNKNOWN_PENDING_RECONCILIATION):
      // Require exact payment_id, integer amount, INR currency, AND correlation marker match.
      const correlated = refunds.filter((r) => {
        const paymentOk = r.payment_id === target.razorpayPaymentId;
        const amountOk = Number.isInteger(r.amount) && r.amount === target.amountPaise;
        const currencyOk = r.currency === 'INR';
        const markerMatches =
          Boolean(target.localKey) &&
          (r.receipt === target.localKey ||
            r.notes?.refundIdempotencyKey === target.localKey);
        return paymentOk && amountOk && currencyOk && markerMatches;
      });

      const amountOnlyMatches = refunds.filter(
        (r) =>
          r.payment_id === target.razorpayPaymentId &&
          Number.isInteger(r.amount) &&
          r.amount === target.amountPaise &&
          r.currency === 'INR'
      );

      if (correlated.length === 1) {
        matched = correlated[0];
      } else if (correlated.length > 1 || (correlated.length === 0 && amountOnlyMatches.length > 0)) {
        // Ambiguous (>1 correlated or un-correlated amount-only match) -> mandatory manual review
        await markCheckedOrManualReview(target, {
          promoteToUnknown: target.localRefundStatus === 'REQUESTED',
          flagOrder: true,
          failureReason: 'Ambiguous provider refunds detected; manual review required',
        });
        manualReviewCount += 1;
        continue;
      } else {
        // 0 matches -> preserve UNKNOWN_PENDING_RECONCILIATION (or promote stale REQUESTED) + manual review
        await markCheckedOrManualReview(target, {
          promoteToUnknown: isStaleRequested,
          flagOrder: true,
        });
        manualReviewCount += 1;
        continue;
      }
    }

    const providerStatus = matched.status;
    const processedAt = matched.created_at ? new Date(matched.created_at * 1000) : now;
    const nextRefundStatus =
      providerStatus === 'processed'
        ? 'PROCESSED'
        : providerStatus === 'failed'
          ? 'FAILED'
          : 'PROCESSING';

    let txResolved = false;
    const dbSession = await mongoose.startSession();
    try {
      await dbSession.withTransaction(async () => {
        txResolved = false;
        if (target.isOrphan) {
          const setFields = {
            'orphanPaymentDetails.$.razorpayRefundId': matched.id.trim(),
            'orphanPaymentDetails.$.refundStatus': nextRefundStatus,
            'orphanPaymentDetails.$.refundLastCheckedAt': now,
          };
          if (nextRefundStatus === 'PROCESSED') {
            setFields['orphanPaymentDetails.$.refundProcessedAt'] = processedAt;
            setFields['orphanPaymentDetails.$.refundFailureReason'] = null;
          } else if (nextRefundStatus === 'FAILED') {
            setFields['orphanPaymentDetails.$.refundFailureReason'] = 'Refund failed at provider';
          }

          const updated = await Payment.findOneAndUpdate(
            {
              _id: target.payment._id,
              orphanPaymentDetails: {
                $elemMatch: {
                  razorpayOrderId: target.orphanOrderId,
                  razorpayPaymentId: target.razorpayPaymentId,
                  refundStatus: target.localRefundStatus,
                  $or: [
                    { razorpayRefundId: { $exists: false } },
                    { razorpayRefundId: null },
                    { razorpayRefundId: matched.id.trim() },
                  ],
                },
              },
            },
            { $set: setFields },
            { returnDocument: 'after', session: dbSession }
          ).lean();

          if (updated) {
            txResolved = true;
            const orderForEmail = await Order.findById(target.payment.orderId)
              .session(dbSession)
              .lean();
            if (nextRefundStatus === 'FAILED') {
              await Order.updateOne(
                { _id: target.payment.orderId },
                { $set: { needsManualReview: true } },
                { session: dbSession }
              );
              if (orderForEmail) {
                await enqueueNotification(
                  {
                    idempotencyKey: `order:${orderForEmail._id.toString()}:REFUND_FAILED:${matched.id.trim()}`,
                    eventType: 'REFUND_FAILED',
                    recipientEmail: orderForEmail.customerSnapshot?.email,
                    userId: orderForEmail.userId || null,
                    orderId: orderForEmail._id,
                    paymentRef: target.razorpayPaymentId,
                    refundRef: matched.id.trim(),
                    isOrphanRefund: true,
                    templateData: buildOrderTemplateData(orderForEmail, {
                      amountPaise: target.amountPaise,
                      refundTarget: 'ORPHAN',
                      reason: 'Refund failed at payment gateway',
                    }),
                  },
                  dbSession
                );
              }
            } else if (nextRefundStatus === 'PROCESSED' && orderForEmail) {
              await enqueueNotification(
                {
                  idempotencyKey: `order:${orderForEmail._id.toString()}:REFUND_COMPLETED:${matched.id.trim()}`,
                  eventType: 'REFUND_COMPLETED',
                  recipientEmail: orderForEmail.customerSnapshot?.email,
                  userId: orderForEmail.userId || null,
                  orderId: orderForEmail._id,
                  paymentRef: target.razorpayPaymentId,
                  refundRef: matched.id.trim(),
                  isOrphanRefund: true,
                  templateData: buildOrderTemplateData(orderForEmail, {
                    amountPaise: target.amountPaise,
                    refundTarget: 'ORPHAN',
                  }),
                },
                dbSession
              );
            }
          }
          return;
        }

        // Accepted payment reconciliation — never change orderStatus, reservationStatus, or inventory
        const setFields = {
          razorpayRefundId: matched.id.trim(),
          refundStatus: nextRefundStatus,
          refundLastCheckedAt: now,
        };
        if (nextRefundStatus === 'PROCESSED') {
          setFields.status = 'REFUNDED';
          setFields.refundProcessedAt = processedAt;
          setFields.refundFailureReason = null;
        } else if (nextRefundStatus === 'FAILED') {
          setFields.refundFailureReason = 'Refund failed at provider';
        }

        const updated = await Payment.findOneAndUpdate(
          {
            _id: target.payment._id,
            refundStatus: target.localRefundStatus,
            $or: [
              { razorpayRefundId: { $exists: false } },
              { razorpayRefundId: null },
              { razorpayRefundId: matched.id.trim() },
            ],
          },
          { $set: setFields },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (updated) {
          txResolved = true;
          const orderForEmail = await Order.findById(target.payment.orderId)
            .session(dbSession)
            .lean();
          if (nextRefundStatus === 'PROCESSED') {
            await Order.updateOne(
              { _id: target.payment.orderId },
              { $set: { paymentStatus: 'REFUNDED' } },
              { session: dbSession }
            );
            if (orderForEmail) {
              await enqueueNotification(
                {
                  idempotencyKey: `order:${orderForEmail._id.toString()}:REFUND_COMPLETED:${matched.id.trim()}`,
                  eventType: 'REFUND_COMPLETED',
                  recipientEmail: orderForEmail.customerSnapshot?.email,
                  userId: orderForEmail.userId || null,
                  orderId: orderForEmail._id,
                  paymentRef: target.razorpayPaymentId,
                  refundRef: matched.id.trim(),
                  isOrphanRefund: false,
                  templateData: buildOrderTemplateData(
                    { ...orderForEmail, paymentStatus: 'REFUNDED' },
                    { amountPaise: target.amountPaise, refundTarget: 'ACCEPTED' }
                  ),
                },
                dbSession
              );
            }
          } else if (nextRefundStatus === 'FAILED') {
            await Order.updateOne(
              { _id: target.payment.orderId },
              { $set: { needsManualReview: true } },
              { session: dbSession }
            );
            if (orderForEmail) {
              await enqueueNotification(
                {
                  idempotencyKey: `order:${orderForEmail._id.toString()}:REFUND_FAILED:${matched.id.trim()}`,
                  eventType: 'REFUND_FAILED',
                  recipientEmail: orderForEmail.customerSnapshot?.email,
                  userId: orderForEmail.userId || null,
                  orderId: orderForEmail._id,
                  paymentRef: target.razorpayPaymentId,
                  refundRef: matched.id.trim(),
                  isOrphanRefund: false,
                  templateData: buildOrderTemplateData(orderForEmail, {
                    amountPaise: target.amountPaise,
                    refundTarget: 'ACCEPTED',
                    reason: 'Refund failed at payment gateway',
                  }),
                },
                dbSession
              );
            }
          }
        }
      });
    } finally {
      await dbSession.endSession();
    }

    if (txResolved) {
      if (nextRefundStatus === 'FAILED') {
        manualReviewCount += 1;
      } else {
        resolvedCount += 1;
      }
    } else {
      manualReviewCount += 1;
    }
  }

  return { scanned: boundedTargets.length, resolvedCount, manualReviewCount };
}
