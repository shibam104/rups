import crypto from 'node:crypto';
import { getEnv } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { Notification } from './notification.model.js';
import { getEmailProvider } from './providers/index.js';
import { renderEmailTemplate } from './templates/emailTemplates.js';

export const NOTIFICATION_LEASE_MS = 60_000;
const BASE_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_DELAY_MS = 30 * 60_000;

export function computeRetryDelayMs(attemptCount, { retryAfterMs = 0, random = Math.random } = {}) {
  const exp = Math.min(BASE_RETRY_DELAY_MS * Math.pow(2, Math.max(0, attemptCount - 1)), MAX_RETRY_DELAY_MS);
  const jitterBound = Math.min(10_000, Math.floor(exp * 0.25));
  const jitter = Math.floor(Math.max(0, Math.min(1, random())) * jitterBound);
  return Math.min(Math.max(exp + jitter, retryAfterMs || 0), MAX_RETRY_DELAY_MS);
}

/**
 * Atomically claims one eligible notification record (PENDING, due RETRY_PENDING,
 * or expired PROCESSING lease) using a unique leaseToken.
 * Can optionally target a specific notificationId for deterministic testing.
 */
export async function claimNextNotification(now = new Date(), { notificationId = null } = {}) {
  const leaseToken = crypto.randomUUID();
  const leaseExpiresAt = new Date(now.getTime() + NOTIFICATION_LEASE_MS);

  const eligibility = {
    $expr: { $lt: ['$attemptCount', '$maxAttempts'] },
    $or: [
      {
        status: { $in: ['PENDING', 'RETRY_PENDING'] },
        $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
      },
      {
        status: 'PROCESSING',
        leaseExpiresAt: { $lte: now },
      },
    ],
  };

  const query = notificationId ? { _id: notificationId, ...eligibility } : eligibility;

  const doc = await Notification.findOneAndUpdate(
    query,
    {
      $set: {
        status: 'PROCESSING',
        leaseToken,
        lockedAt: now,
        leaseExpiresAt,
      },
      $inc: { attemptCount: 1 },
    },
    { returnDocument: 'after', sort: { nextRetryAt: 1, createdAt: 1 } }
  ).lean();

  return doc ? { doc, leaseToken } : null;
}

/**
 * Delivers one already-claimed notification outside any MongoDB transaction and
 * writes the outcome conditionally using lease-token fencing so stale workers
 * can never overwrite a newer worker's result.
 */
export async function deliverClaimedNotification(
  doc,
  leaseToken,
  { provider = null, now = new Date(), random = Math.random } = {}
) {
  const env = getEnv();
  const activeProvider = provider ?? getEmailProvider();
  const storeConfig = {
    name: env.STORE_PUBLIC_NAME,
    pickupAddress: env.STORE_PICKUP_ADDRESS,
    contactEmail: env.STORE_CONTACT_EMAIL,
    contactPhone: env.STORE_CONTACT_PHONE,
  };

  let rendered;
  try {
    rendered = renderEmailTemplate(doc.eventType, doc.templateData || {}, storeConfig);
  } catch (renderErr) {
    const errMsg = String(renderErr?.message || 'Template render failed').slice(0, 300);
    const updated = await Notification.findOneAndUpdate(
      { _id: doc._id, status: 'PROCESSING', leaseToken },
      {
        $set: {
          status: 'FAILED',
          nextRetryAt: null,
          leaseToken: null,
          leaseExpiresAt: null,
          lastErrorCode: 'TEMPLATE_RENDER_ERROR',
          lastErrorMessage: errMsg,
          lastOutcomeAmbiguous: false,
        },
      },
      { returnDocument: 'after' }
    ).lean();
    if (!updated) {
      return { outcome: 'LEASE_LOST' };
    }
    return { outcome: 'FAILED' };
  }

  try {
    const sent = await activeProvider.send({
      to: doc.recipientEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey: doc.idempotencyKey,
    });

    const updated = await Notification.findOneAndUpdate(
      { _id: doc._id, status: 'PROCESSING', leaseToken },
      {
        $set: {
          status: 'SENT',
          provider: activeProvider.name || env.EMAIL_PROVIDER,
          providerMessageId: sent?.providerMessageId || null,
          sentAt: now,
          nextRetryAt: null,
          leaseToken: null,
          leaseExpiresAt: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          lastOutcomeAmbiguous: false,
        },
      },
      { returnDocument: 'after' }
    ).lean();

    if (!updated) {
      logger.warn(
        { notificationId: doc._id.toString(), orderId: doc.orderId.toString(), eventType: doc.eventType },
        'Stale notification worker finished send after lease loss; state left untouched'
      );
      return { outcome: 'LEASE_LOST' };
    }

    return { outcome: 'SENT', providerMessageId: sent?.providerMessageId || null };
  } catch (err) {
    const code = String(err?.code || 'DELIVERY_ERROR').slice(0, 100);
    const safeMsg = String(err?.message || 'Email delivery failed').slice(0, 400);
    const retryable = Boolean(err?.retryable);
    const ambiguous = Boolean(err?.ambiguous);
    const exhausted = doc.attemptCount >= doc.maxAttempts;

    const finalFailure = !retryable || exhausted;
    const delayMs = finalFailure
      ? 0
      : computeRetryDelayMs(doc.attemptCount, { retryAfterMs: err?.retryAfterMs || 0, random });
    const nextRetryAt = finalFailure ? null : new Date(now.getTime() + delayMs);

    const updated = await Notification.findOneAndUpdate(
      { _id: doc._id, status: 'PROCESSING', leaseToken },
      {
        $set: {
          status: finalFailure ? 'FAILED' : 'RETRY_PENDING',
          nextRetryAt,
          leaseToken: null,
          leaseExpiresAt: null,
          lastErrorCode: code,
          lastErrorMessage: safeMsg,
          lastOutcomeAmbiguous: ambiguous,
        },
      },
      { returnDocument: 'after' }
    ).lean();

    if (!updated) {
      logger.warn(
        { notificationId: doc._id.toString(), orderId: doc.orderId.toString(), eventType: doc.eventType },
        'Stale notification worker failed after lease loss; state left untouched'
      );
      return { outcome: 'LEASE_LOST' };
    }

    logger.warn(
      {
        notificationId: doc._id.toString(),
        orderId: doc.orderId.toString(),
        eventType: doc.eventType,
        status: updated.status,
        attemptCount: doc.attemptCount,
        errorCode: code,
        ambiguous,
      },
      finalFailure
        ? 'Notification delivery permanently failed'
        : 'Notification delivery failed; scheduled for retry'
    );

    return { outcome: finalFailure ? 'FAILED' : 'RETRY_PENDING', errorCode: code, ambiguous };
  }
}

/**
 * Transitions exhausted notifications (attemptCount >= maxAttempts) that are
 * PENDING, RETRY_PENDING, or stuck in an expired PROCESSING lease to FAILED
 * without invoking the email provider. Never overwrites active unexpired leases
 * and preserves `lastOutcomeAmbiguous`.
 */
export async function failExhaustedNotifications({ batchSize = 20, now = new Date() } = {}) {
  const exhaustedFilter = {
    $expr: { $gte: ['$attemptCount', '$maxAttempts'] },
    $or: [
      { status: { $in: ['PENDING', 'RETRY_PENDING'] } },
      { status: 'PROCESSING', leaseExpiresAt: { $lte: now } },
    ],
  };

  const candidates = await Notification.find(exhaustedFilter)
    .select('_id')
    .sort({ updatedAt: 1, _id: 1 })
    .limit(batchSize)
    .lean();

  let failedExhaustedCount = 0;

  for (const candidate of candidates) {
    const updated = await Notification.findOneAndUpdate(
      { _id: candidate._id, ...exhaustedFilter },
      {
        $set: {
          status: 'FAILED',
          nextRetryAt: null,
          leaseToken: null,
          lockedAt: null,
          leaseExpiresAt: null,
          lastErrorCode: 'MAX_ATTEMPTS_EXHAUSTED',
          lastErrorMessage:
            'Notification reached maximum delivery attempts without succeeding',
        },
      },
      { returnDocument: 'after' }
    ).lean();

    if (updated) {
      failedExhaustedCount += 1;
      logger.warn(
        {
          notificationId: updated._id.toString(),
          orderId: updated.orderId.toString(),
          eventType: updated.eventType,
          attemptCount: updated.attemptCount,
          maxAttempts: updated.maxAttempts,
          ambiguous: Boolean(updated.lastOutcomeAmbiguous),
        },
        'Recovered exhausted notification as FAILED without further provider send'
      );
    }
  }

  return { scanned: candidates.length, failedExhaustedCount };
}

/**
 * Processes up to `batchSize` due email notifications sequentially.
 * Runs exhausted-record recovery before claiming new work.
 * When EMAIL_ENABLED=false (and no test provider is injected), returns immediately
 * leaving outbox records safely queued as PENDING.
 */
export async function processNotificationBatch({
  batchSize = 20,
  now = new Date(),
  provider = null,
  random = Math.random,
} = {}) {
  const env = getEnv();
  if (!provider && !env.EMAIL_ENABLED) {
    return {
      skipped: 'disabled',
      scanned: 0,
      sentCount: 0,
      retryCount: 0,
      failedCount: 0,
      leaseLostCount: 0,
      exhaustedCount: 0,
    };
  }

  const exhausted = await failExhaustedNotifications({ batchSize, now });

  let scanned = 0;
  let sentCount = 0;
  let retryCount = 0;
  let failedCount = 0;
  let leaseLostCount = 0;

  for (let i = 0; i < batchSize; i += 1) {
    const claimed = await claimNextNotification(now);
    if (!claimed) break;

    scanned += 1;
    const res = await deliverClaimedNotification(claimed.doc, claimed.leaseToken, {
      provider,
      now,
      random,
    });
    if (res.outcome === 'SENT') sentCount += 1;
    else if (res.outcome === 'RETRY_PENDING') retryCount += 1;
    else if (res.outcome === 'FAILED') failedCount += 1;
    else if (res.outcome === 'LEASE_LOST') leaseLostCount += 1;
  }

  return {
    scanned,
    sentCount,
    retryCount,
    failedCount,
    leaseLostCount,
    exhaustedCount: exhausted.failedExhaustedCount,
  };
}
