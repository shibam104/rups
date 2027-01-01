import { z } from 'zod';
import { getEnv } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { Notification } from './notification.model.js';

const emailSchema = z.string().trim().toLowerCase().email().max(254);

function maskEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) return '***';
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0] || '*'}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

/**
 * Extracts strictly sanitized, server-derived display data from an Order document.
 * NEVER includes guestAccessToken, guestAccessTokenHash, internal DB IDs, or payment secrets.
 */
export function buildOrderTemplateData(order, extra = {}) {
  const items = Array.isArray(order?.items)
    ? order.items.map((item) => ({
        name: String(item.name || 'Item').slice(0, 140),
        variantLabel: item.variantLabel ? String(item.variantLabel).slice(0, 100) : null,
        quantity: Number.isInteger(item.quantity) ? item.quantity : 1,
        lineTotalPaise: Number.isInteger(item.lineTotalPaise) ? item.lineTotalPaise : 0,
      }))
    : [];

  return {
    orderNumber: String(order?.orderNumber || ''),
    customerName: String(order?.customerSnapshot?.name || 'Customer').slice(0, 120),
    items,
    subtotalPaise: Number.isInteger(order?.subtotalPaise) ? order.subtotalPaise : 0,
    taxPaise: Number.isInteger(order?.taxPaise) ? order.taxPaise : 0,
    totalPaise: Number.isInteger(order?.totalPaise) ? order.totalPaise : 0,
    paymentMethod: order?.paymentMethod || null,
    orderStatus: order?.orderStatus || null,
    paymentStatus: order?.paymentStatus || null,
    reservationExpiresAt: order?.reservationExpiresAt
      ? new Date(order.reservationExpiresAt).toISOString()
      : null,
    ...(extra.amountPaise !== undefined ? { amountPaise: extra.amountPaise } : {}),
    ...(extra.reason ? { reason: String(extra.reason).slice(0, 240) } : {}),
    ...(extra.collectedMethod ? { collectedMethod: String(extra.collectedMethod).slice(0, 40) } : {}),
    ...(extra.refundTarget ? { refundTarget: extra.refundTarget } : {}),
  };
}

/**
 * Atomically enqueues a transactional email notification inside the SAME MongoDB
 * transaction as the business event (`dbSession`).
 *
 * Uses `$setOnInsert` upsert so duplicate webhooks, repeated admin actions,
 * repeated reconciliations, or retried transaction callbacks NEVER throw E11000
 * and NEVER abort the enclosing WiredTiger transaction.
 */
export async function enqueueNotification(
  {
    idempotencyKey,
    eventType,
    recipientEmail,
    userId = null,
    orderId,
    paymentRef = null,
    refundRef = null,
    isOrphanRefund = false,
    templateData = {},
    maxAttempts = null,
  },
  dbSession
) {
  const parsedEmail = emailSchema.safeParse(recipientEmail);
  if (!parsedEmail.success) {
    logger.warn(
      { orderId: orderId?.toString?.() || null, eventType, idempotencyKey },
      'Skipping notification enqueue because order recipient email is missing or invalid'
    );
    return { enqueued: false, reason: 'INVALID_RECIPIENT_EMAIL' };
  }

  const env = getEnv();
  const now = new Date();
  const resolvedMaxAttempts = maxAttempts ?? env.EMAIL_MAX_ATTEMPTS;

  const result = await Notification.updateOne(
    { idempotencyKey },
    {
      $setOnInsert: {
        idempotencyKey,
        eventType,
        recipientEmail: parsedEmail.data,
        userId,
        orderId,
        paymentRef,
        refundRef,
        isOrphanRefund: Boolean(isOrphanRefund),
        templateData,
        status: 'PENDING',
        attemptCount: 0,
        maxAttempts: resolvedMaxAttempts,
        nextRetryAt: now,
        leaseToken: null,
        lockedAt: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        lastOutcomeAmbiguous: false,
        provider: env.EMAIL_PROVIDER,
        providerMessageId: null,
        sentAt: null,
      },
    },
    { upsert: true, ...(dbSession ? { session: dbSession } : {}) }
  );

  return { enqueued: result.upsertedCount === 1, duplicate: result.upsertedCount === 0 };
}

/**
 * Read-only admin operational visibility endpoint.
 * Returns only sanitized status fields (masked email, no templateData/body, no secrets).
 */
export async function listNotificationsAdmin({
  status,
  eventType,
  orderId,
  page = 1,
  limit = 20,
} = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (eventType) filter.eventType = eventType;
  if (orderId) filter.orderId = orderId;

  const skip = (page - 1) * limit;
  const [rows, total] = await Promise.all([
    Notification.find(filter)
      .select(
        'idempotencyKey eventType recipientEmail orderId paymentRef refundRef isOrphanRefund status attemptCount maxAttempts nextRetryAt lastErrorCode lastErrorMessage lastOutcomeAmbiguous provider providerMessageId sentAt createdAt updatedAt'
      )
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Notification.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    items: rows.map((row) => ({
      id: row._id.toString(),
      idempotencyKey: row.idempotencyKey,
      eventType: row.eventType,
      recipientEmailMasked: maskEmail(row.recipientEmail),
      orderId: row.orderId.toString(),
      paymentRef: row.paymentRef,
      refundRef: row.refundRef,
      isOrphanRefund: Boolean(row.isOrphanRefund),
      status: row.status,
      attemptCount: row.attemptCount,
      maxAttempts: row.maxAttempts,
      nextRetryAt: row.nextRetryAt,
      lastErrorCode: row.lastErrorCode,
      lastErrorMessage: row.lastErrorMessage,
      lastOutcomeAmbiguous: Boolean(row.lastOutcomeAmbiguous),
      provider: row.provider,
      providerMessageId: row.providerMessageId,
      sentAt: row.sentAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    pagination: { page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
  };
}
