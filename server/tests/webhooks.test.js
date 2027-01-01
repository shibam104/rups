import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import { getRazorpayClient } from '../src/config/razorpay.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { InventoryTransaction } from '../src/modules/inventory/inventoryTransaction.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { WebhookEvent } from '../src/modules/payments/webhookEvent.model.js';
import {
  MAX_WEBHOOK_ATTEMPTS,
  claimNextWebhookEvent,
  failEventFenced,
  processClaimedWebhookEvent,
} from '../src/modules/payments/webhook.service.js';
import { expireOverdueReservations } from '../src/jobs/expireReservations.job.js';
import * as expireReservationsJob from '../src/jobs/expireReservations.job.js';
import {
  reconcileAmbiguousInitiations,
  reconcileOrphanProviderOrders,
  reconcileWebhookEvents,
} from '../src/jobs/reconcilePayments.job.js';
import { createReconciliationScheduler } from '../src/jobs/scheduler.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

function signWebhook(rawBuffer, secret = getEnv().RAZORPAY_WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(rawBuffer).digest('hex');
}

function sendSignedWebhook({ eventId, rawBody, signature, omitSignature = false }) {
  const rawStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const buf = Buffer.from(rawStr, 'utf8');
  const req = request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json');

  if (eventId !== undefined) {
    req.set('x-razorpay-event-id', eventId);
  }
  if (!omitSignature) {
    req.set('x-razorpay-signature', signature ?? signWebhook(buf));
  }
  // Pass raw string (not Buffer) so Superagent does not JSON-serialize Buffer as { type: "Buffer", data: [...] }
  return req.send(rawStr);
}

function buildPaymentPayload(event, { orderId, paymentId, amount, currency = 'INR', method = 'upi', status, errorCode, errorDescription }) {
  return {
    entity: 'event',
    account_id: 'acc_test_123',
    event,
    created_at: Math.floor(Date.now() / 1000),
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: orderId,
          amount,
          currency,
          method,
          status:
            status ||
            (event === 'payment.captured'
              ? 'captured'
              : event === 'payment.authorized'
                ? 'authorized'
                : 'failed'),
          ...(errorCode ? { error_code: errorCode } : {}),
          ...(errorDescription ? { error_description: errorDescription } : {}),
          captured_at: Math.floor(Date.now() / 1000),
        },
      },
    },
  };
}

function buildOrderPaidPayload({ orderId, paymentId, amount, currency = 'INR', receipt }) {
  return {
    entity: 'event',
    account_id: 'acc_test_123',
    event: 'order.paid',
    created_at: Math.floor(Date.now() / 1000),
    payload: {
      order: {
        entity: {
          id: orderId,
          amount,
          amount_paid: amount,
          currency,
          status: 'paid',
          receipt,
        },
      },
      payment: {
        entity: {
          id: paymentId,
          order_id: orderId,
          amount,
          currency,
          method: 'card',
          status: 'captured',
          captured_at: Math.floor(Date.now() / 1000),
        },
      },
    },
  };
}

async function createUserAndToken(role, email) {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  const user = await User.create({
    name: `${role} user`,
    email,
    phone: '9876543210',
    passwordHash,
    role,
    isActive: true,
  });
  const res = await request(app).post('/api/v1/auth/login').send({
    email,
    password: 'TestPassword123',
  });
  return { user, token: res.body.data.accessToken };
}

async function seedVariant(sku = 'WH-SKU-1', pricePaise = 49900, stock = 10) {
  const cat = await Category.create({
    name: `Cat ${sku}`,
    slug: `cat-${sku.toLowerCase()}`,
    isActive: true,
  });
  const brand = await Brand.create({
    name: `Brand ${sku}`,
    slug: `brand-${sku.toLowerCase()}`,
    isActive: true,
  });
  const product = await Product.create({
    name: `Prod ${sku}`,
    slug: `prod-${sku.toLowerCase()}`,
    description: 'Webhook test product',
    categoryId: cat._id,
    brandId: brand._id,
    hasVariants: false,
    isActive: true,
    isArchived: false,
  });
  return ProductVariant.create({
    productId: product._id,
    sku,
    label: 'Default',
    optionKey: '__default__',
    pricePaise,
    stockQuantity: stock,
    reservedQuantity: 0,
    isActive: true,
    isArchived: false,
  });
}

async function createInitiatedRazorpayOrder({
  email = 'wh-cust@test.com',
  sku = 'WH-1',
  pricePaise = 50000,
  stock = 10,
  quantity = 2,
  rzpOrderId = 'order_RZP_WH_1',
} = {}) {
  const customer = await createUserAndToken('customer', email);
  const variant = await seedVariant(sku, pricePaise, stock);

  const orderRes = await request(app)
    .post('/api/v1/orders')
    .set('Authorization', `Bearer ${customer.token}`)
    .send({
      paymentMethod: 'RAZORPAY',
      items: [{ variantId: variant._id.toString(), quantity }],
    });
  expect(orderRes.status).toBe(201);
  const order = orderRes.body.data.order;

  const rzpClient = getRazorpayClient();
  vi.spyOn(rzpClient.orders, 'create').mockResolvedValueOnce({
    id: rzpOrderId,
    amount: order.totalPaise,
    currency: 'INR',
  });

  const initRes = await request(app)
    .post('/api/v1/payments/razorpay/create-order')
    .set('Authorization', `Bearer ${customer.token}`)
    .send({ orderId: order.id });
  expect(initRes.status).toBe(200);

  return { customer, variant, order, rzpOrderId };
}

beforeAll(async () => {
  await startTestDB();
  app = createApp();
});

beforeEach(async () => {
  await clearTestDB();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await stopTestDB();
});

describe('Phase 3B.2 — Razorpay Webhooks, Idempotency & Reconciliation', () => {
  describe('Signature & raw-body verification', () => {
    it('verifies HMAC against exact raw request bytes including whitespace and non-standard key order', async () => {
      const { order, variant, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'raw1@test.com',
        sku: 'WH-RAW-1',
      });

      // Intentionally unusual whitespace and key ordering — JSON.stringify would break this signature
      const rawJson = `{\n   "payload" : { "payment" : { "entity" : { "id": "pay_raw_1", "order_id": "${rzpOrderId}", "amount": ${order.totalPaise}, "currency": "INR", "method": "upi", "status": "captured", "captured_at": 1735560000 } } },\n   "event"   :   "payment.captured"\n}`;
      const res = await sendSignedWebhook({
        eventId: 'evt_raw_whitespace_1',
        rawBody: rawJson,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('PROCESSED');

      const freshOrder = await Order.findById(order.id).lean();
      expect(freshOrder.orderStatus).toBe('CONFIRMED');
      expect(freshOrder.paymentStatus).toBe('PAID');
      expect(freshOrder.reservationStatus).toBe('COMMITTED');

      const freshVariant = await ProductVariant.findById(variant._id).lean();
      expect(freshVariant.stockQuantity).toBe(8);
      expect(freshVariant.reservedQuantity).toBe(0);
    });

    it('rejects invalid signature, modified payload, missing signature header, and malformed JSON', async () => {
      const { order, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'raw2@test.com',
        sku: 'WH-RAW-2',
      });

      const original = JSON.stringify(
        buildPaymentPayload('payment.captured', {
          orderId: rzpOrderId,
          paymentId: 'pay_bad_sig',
          amount: order.totalPaise,
        })
      );

      // Invalid signature (wrong secret)
      const invalidSig = await sendSignedWebhook({
        eventId: 'evt_invalid_sig',
        rawBody: original,
        signature: signWebhook(Buffer.from(original, 'utf8'), 'wrong-webhook-secret'),
      });
      expect(invalidSig.status).toBe(401);
      expect(invalidSig.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');

      // Modified payload (signed original, sent altered bytes)
      const tampered = original.replace('"amount":' + order.totalPaise, '"amount":100');
      const modified = await sendSignedWebhook({
        eventId: 'evt_tampered',
        rawBody: tampered,
        signature: signWebhook(Buffer.from(original, 'utf8')),
      });
      expect(modified.status).toBe(401);

      // Missing signature header
      const missingSig = await sendSignedWebhook({
        eventId: 'evt_missing_sig',
        rawBody: original,
        omitSignature: true,
      });
      expect(missingSig.status).toBe(401);

      // Malformed JSON with valid signature
      const badJson = '{"event":"payment.captured", invalid';
      const malformed = await sendSignedWebhook({
        eventId: 'evt_malformed_json',
        rawBody: badJson,
      });
      expect(malformed.status).toBe(400);
      expect(malformed.body.error.code).toBe('INVALID_JSON');

      // Zero DB mutation and zero stored webhook events
      const freshOrder = await Order.findById(order.id).lean();
      expect(freshOrder.orderStatus).toBe('PENDING_PAYMENT');
      expect(freshOrder.paymentStatus).toBe('PENDING');
      expect(await WebhookEvent.countDocuments({})).toBe(0);
    });
  });

  describe('Durable receipt, idempotency & fenced lease recovery', () => {
    it('handles sequential duplicate and concurrent duplicate deliveries without double-committing stock', async () => {
      const { order, variant, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'dup1@test.com',
        sku: 'WH-DUP-1',
      });
      const raw = JSON.stringify(
        buildPaymentPayload('payment.captured', {
          orderId: rzpOrderId,
          paymentId: 'pay_dup_1',
          amount: order.totalPaise,
        })
      );

      // Concurrent duplicate deliveries
      const [r1, r2] = await Promise.all([
        sendSignedWebhook({ eventId: 'evt_dup_concurrent', rawBody: raw }),
        sendSignedWebhook({ eventId: 'evt_dup_concurrent', rawBody: raw }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect([[200, 200], [200, 503]]).toContainEqual(statuses);

      // Sequential replay after completion
      const replay = await sendSignedWebhook({ eventId: 'evt_dup_concurrent', rawBody: raw });
      expect(replay.status).toBe(200);
      expect(replay.body.data.duplicate).toBe(true);
      expect(replay.body.data.status).toBe('PROCESSED');

      // Exactly 1 COMMIT_SALE entry and stock deducted exactly once
      const commitCount = await InventoryTransaction.countDocuments({
        orderId: order.id,
        type: 'COMMIT_SALE',
      });
      expect(commitCount).toBe(1);

      const freshVariant = await ProductVariant.findById(variant._id).lean();
      expect(freshVariant.stockQuantity).toBe(8);
      expect(freshVariant.reservedQuantity).toBe(0);
    });

    it('fences out a stale worker whose lease expired and was reclaimed by another worker', async () => {
      const { order, variant, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'lease1@test.com',
        sku: 'WH-LEASE-1',
      });

      const evt = await WebhookEvent.create({
        provider: 'RAZORPAY',
        eventId: 'evt_stale_lease_1',
        eventType: 'payment.captured',
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: 'pay_lease_1',
        payloadSummary: {
          event: 'payment.captured',
          payment: {
            id: 'pay_lease_1',
            order_id: rzpOrderId,
            amount: order.totalPaise,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
            captured_at: Math.floor(Date.now() / 1000),
          },
        },
        processingStatus: 'RECEIVED',
        attemptCount: 0,
      });

      // Worker A claims lease
      const workerA = await claimNextWebhookEvent(evt._id);
      expect(workerA).not.toBeNull();

      // Advance Worker A's lease expiry into the past (simulate stall/crash)
      await WebhookEvent.updateOne(
        { _id: evt._id },
        { $set: { leaseExpiresAt: new Date(Date.now() - 5_000) } }
      );

      // Worker B reclaims expired lease with a new token
      const workerB = await claimNextWebhookEvent(evt._id);
      expect(workerB).not.toBeNull();
      expect(workerB.leaseToken).not.toBe(workerA.leaseToken);
      expect(workerB.doc.attemptCount).toBe(2);

      // Worker A tries to complete while Worker B owns the lease -> fenced out & rolled back!
      await expect(
        processClaimedWebhookEvent(workerA.doc, workerA.leaseToken)
      ).rejects.toMatchObject({ code: 'WEBHOOK_LEASE_LOST' });

      // Rollback verified: order still pending, stock untouched
      const midOrder = await Order.findById(order.id).lean();
      expect(midOrder.orderStatus).toBe('PENDING_PAYMENT');
      expect(midOrder.paymentStatus).toBe('PENDING');
      expect(
        await InventoryTransaction.countDocuments({ orderId: order.id, type: 'COMMIT_SALE' })
      ).toBe(0);

      // Worker A calling failEventFenced also cannot overwrite Worker B's claim
      const staleFail = await failEventFenced(workerA.doc, workerA.leaseToken, new Error('stale'));
      expect(staleFail.leaseLost).toBe(true);
      const stillProcessing = await WebhookEvent.findById(evt._id).lean();
      expect(stillProcessing.processingStatus).toBe('PROCESSING');
      expect(stillProcessing.leaseToken).toBe(workerB.leaseToken);

      // Worker B completes successfully
      const bResult = await processClaimedWebhookEvent(workerB.doc, workerB.leaseToken);
      expect(bResult.status).toBe('PROCESSED');

      const finalOrder = await Order.findById(order.id).lean();
      expect(finalOrder.orderStatus).toBe('CONFIRMED');
      expect(finalOrder.paymentStatus).toBe('PAID');
      expect(finalOrder.reservationStatus).toBe('COMMITTED');

      const finalVariant = await ProductVariant.findById(variant._id).lean();
      expect(finalVariant.stockQuantity).toBe(8);
      expect(finalVariant.reservedQuantity).toBe(0);
      expect(
        await InventoryTransaction.countDocuments({ orderId: order.id, type: 'COMMIT_SALE' })
      ).toBe(1);
    });

    it('marks transient failures as RETRYABLE_FAILED (503), DEAD_LETTER after max attempts (200), and returns 500 if receipt persistence fails', async () => {
      const { order, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'retry1@test.com',
        sku: 'WH-RETRY-1',
      });
      const raw = JSON.stringify(
        buildPaymentPayload('payment.captured', {
          orderId: rzpOrderId,
          paymentId: 'pay_retry_1',
          amount: order.totalPaise,
        })
      );

      // Receipt persistence failure must NOT return 200
      const createSpy = vi
        .spyOn(WebhookEvent, 'create')
        .mockRejectedValueOnce(new Error('DB write unavailable'));
      const receiptFail = await sendSignedWebhook({ eventId: 'evt_receipt_fail', rawBody: raw });
      expect(receiptFail.status).toBe(500);
      createSpy.mockRestore();

      // Transient processing failure -> RETRYABLE_FAILED + 503
      const orderFindSpy = vi
        .spyOn(Order, 'findById')
        .mockImplementationOnce(() => {
          throw new Error('Transient Mongo error');
        });
      const failRes = await sendSignedWebhook({ eventId: 'evt_retry_flow', rawBody: raw });
      expect(failRes.status).toBe(503);
      expect(failRes.body.data.status).toBe('RETRYABLE_FAILED');
      orderFindSpy.mockRestore();

      const stored = await WebhookEvent.findOne({ eventId: 'evt_retry_flow' }).lean();
      expect(stored.processingStatus).toBe('RETRYABLE_FAILED');
      expect(stored.attemptCount).toBe(1);
      expect(stored.nextRetryAt).toBeTruthy();

      // Make retry immediately due and run reconciliation sweep -> succeeds!
      await WebhookEvent.updateOne(
        { _id: stored._id },
        { $set: { nextRetryAt: new Date(Date.now() - 1_000) } }
      );
      const sweep = await reconcileWebhookEvents();
      expect(sweep.processedCount).toBe(1);
      const recovered = await WebhookEvent.findById(stored._id).lean();
      expect(recovered.processingStatus).toBe('PROCESSED');
      expect(recovered.attemptCount).toBe(2);

      // DEAD_LETTER after MAX_WEBHOOK_ATTEMPTS returns 200 so provider stops retrying
      await WebhookEvent.create({
        provider: 'RAZORPAY',
        eventId: 'evt_dead_letter',
        eventType: 'payment.captured',
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: 'pay_dl_1',
        payloadSummary: {
          event: 'payment.captured',
          payment: {
            id: 'pay_dl_1',
            order_id: rzpOrderId,
            amount: order.totalPaise,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
            captured_at: Math.floor(Date.now() / 1000),
          },
        },
        processingStatus: 'RETRYABLE_FAILED',
        attemptCount: MAX_WEBHOOK_ATTEMPTS - 1,
        nextRetryAt: new Date(Date.now() - 1_000),
      });
      const dlSpy = vi.spyOn(Order, 'findById').mockImplementationOnce(() => {
        throw new Error('Persistent failure');
      });
      const dlRes = await sendSignedWebhook({ eventId: 'evt_dead_letter', rawBody: raw });
      expect(dlRes.status).toBe(200);
      expect(dlRes.body.data.status).toBe('DEAD_LETTER');
      dlSpy.mockRestore();

      const dlDoc = await WebhookEvent.findOne({ eventId: 'evt_dead_letter' }).lean();
      expect(dlDoc.processingStatus).toBe('DEAD_LETTER');
      expect(dlDoc.attemptCount).toBe(MAX_WEBHOOK_ATTEMPTS);
    });
  });

  describe('Payment lifecycle transitions & validation guards', () => {
    it('handles payment.authorized without marking PAID or committing stock, then captures on payment.captured, and keeps order.paid idempotent', async () => {
      const { order, variant, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'life1@test.com',
        sku: 'WH-LIFE-1',
      });

      // 1. payment.authorized -> AUTHORIZED only
      const authRes = await sendSignedWebhook({
        eventId: 'evt_auth_1',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.authorized', {
            orderId: rzpOrderId,
            paymentId: 'pay_life_1',
            amount: order.totalPaise,
          })
        ),
      });
      expect(authRes.status).toBe(200);

      let payDoc = await Payment.findOne({ orderId: order.id }).lean();
      let ordDoc = await Order.findById(order.id).lean();
      expect(payDoc.status).toBe('AUTHORIZED');
      expect(payDoc.authorizedAt).toBeTruthy();
      expect(ordDoc.orderStatus).toBe('PENDING_PAYMENT');
      expect(ordDoc.paymentStatus).toBe('PENDING');
      expect(ordDoc.reservationStatus).toBe('RESERVED');
      expect(
        await InventoryTransaction.countDocuments({ orderId: order.id, type: 'COMMIT_SALE' })
      ).toBe(0);

      // Out-of-order payment.failed for a different attempt must NOT regress AUTHORIZED
      const otherFailRes = await sendSignedWebhook({
        eventId: 'evt_other_attempt_fail',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.failed', {
            orderId: rzpOrderId,
            paymentId: 'pay_earlier_failed_attempt',
            amount: order.totalPaise,
            errorCode: 'BAD_REQUEST_ERROR',
          })
        ),
      });
      expect(otherFailRes.status).toBe(200);
      expect(otherFailRes.body.data.status).toBe('IGNORED');
      payDoc = await Payment.findOne({ orderId: order.id }).lean();
      expect(payDoc.status).toBe('AUTHORIZED');

      // 2. payment.captured -> CONFIRMED / PAID / COMMITTED + COMMIT_SALE
      const capRes = await sendSignedWebhook({
        eventId: 'evt_cap_1',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: rzpOrderId,
            paymentId: 'pay_life_1',
            amount: order.totalPaise,
          })
        ),
      });
      expect(capRes.status).toBe(200);
      expect(capRes.body.data.status).toBe('PROCESSED');

      payDoc = await Payment.findOne({ orderId: order.id }).lean();
      ordDoc = await Order.findById(order.id).lean();
      expect(payDoc.status).toBe('CAPTURED');
      expect(ordDoc.orderStatus).toBe('CONFIRMED');
      expect(ordDoc.paymentStatus).toBe('PAID');
      expect(ordDoc.reservationStatus).toBe('COMMITTED');

      // 3. order.paid after payment.captured (different eventId) -> idempotent no-op
      const paidRes = await sendSignedWebhook({
        eventId: 'evt_order_paid_1',
        rawBody: JSON.stringify(
          buildOrderPaidPayload({
            orderId: rzpOrderId,
            paymentId: 'pay_life_1',
            amount: order.totalPaise,
            receipt: order.orderNumber,
          })
        ),
      });
      expect(paidRes.status).toBe(200);

      // 4. Stale payment.failed & payment.authorized after capture must NOT regress state
      const staleFail = await sendSignedWebhook({
        eventId: 'evt_stale_fail_after_cap',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.failed', {
            orderId: rzpOrderId,
            paymentId: 'pay_life_1',
            amount: order.totalPaise,
          })
        ),
      });
      expect(staleFail.status).toBe(200);
      expect(staleFail.body.data.status).toBe('IGNORED');

      const staleAuth = await sendSignedWebhook({
        eventId: 'evt_stale_auth_after_cap',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.authorized', {
            orderId: rzpOrderId,
            paymentId: 'pay_life_1',
            amount: order.totalPaise,
          })
        ),
      });
      expect(staleAuth.status).toBe(200);
      expect(staleAuth.body.data.status).toBe('IGNORED');

      payDoc = await Payment.findOne({ orderId: order.id }).lean();
      ordDoc = await Order.findById(order.id).lean();
      expect(payDoc.status).toBe('CAPTURED');
      expect(ordDoc.paymentStatus).toBe('PAID');
      expect(
        await InventoryTransaction.countDocuments({ orderId: order.id, type: 'COMMIT_SALE' })
      ).toBe(1);
      const freshVariant = await ProductVariant.findById(variant._id).lean();
      expect(freshVariant.stockQuantity).toBe(8);
      expect(freshVariant.reservedQuantity).toBe(0);
    });

    it('records payment.failed on an active unpaid order without releasing reservation', async () => {
      const { order, variant, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'failactive@test.com',
        sku: 'WH-FAIL-1',
      });

      const res = await sendSignedWebhook({
        eventId: 'evt_fail_active_1',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.failed', {
            orderId: rzpOrderId,
            paymentId: 'pay_fail_active_1',
            amount: order.totalPaise,
            errorCode: 'GATEWAY_ERROR',
            errorDescription: 'Bank declined',
          })
        ),
      });
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('PROCESSED');

      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const ordDoc = await Order.findById(order.id).lean();
      const freshVar = await ProductVariant.findById(variant._id).lean();
      expect(payDoc.status).toBe('FAILED');
      expect(payDoc.failureCode).toBe('GATEWAY_ERROR');
      expect(ordDoc.orderStatus).toBe('PENDING_PAYMENT');
      expect(ordDoc.reservationStatus).toBe('RESERVED');
      expect(freshVar.reservedQuantity).toBe(2);
    });

    it('flags manual review and ignores amount mismatch, currency mismatch, and captured payment ID mismatch', async () => {
      const { order, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'mismatch1@test.com',
        sku: 'WH-MIS-1',
      });

      // Amount mismatch
      const amtRes = await sendSignedWebhook({
        eventId: 'evt_amt_mismatch',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: rzpOrderId,
            paymentId: 'pay_bad_amt',
            amount: order.totalPaise - 100,
          })
        ),
      });
      expect(amtRes.status).toBe(200);
      expect(amtRes.body.data.status).toBe('IGNORED');
      let ordDoc = await Order.findById(order.id).lean();
      expect(ordDoc.needsManualReview).toBe(true);
      expect(ordDoc.paymentStatus).toBe('PENDING');

      // Reset flag for currency mismatch check
      await Order.updateOne({ _id: order.id }, { $set: { needsManualReview: false } });
      const curRes = await sendSignedWebhook({
        eventId: 'evt_cur_mismatch',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: rzpOrderId,
            paymentId: 'pay_bad_cur',
            amount: order.totalPaise,
            currency: 'USD',
          })
        ),
      });
      expect(curRes.status).toBe(200);
      expect(curRes.body.data.status).toBe('IGNORED');
      ordDoc = await Order.findById(order.id).lean();
      expect(ordDoc.needsManualReview).toBe(true);
      expect(ordDoc.paymentStatus).toBe('PENDING');

      // Reset flag, capture pay_legit, then send conflicting pay_second
      await Order.updateOne({ _id: order.id }, { $set: { needsManualReview: false } });
      await sendSignedWebhook({
        eventId: 'evt_cap_legit',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: rzpOrderId,
            paymentId: 'pay_legit',
            amount: order.totalPaise,
          })
        ),
      });
      const conflictRes = await sendSignedWebhook({
        eventId: 'evt_cap_conflict',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: rzpOrderId,
            paymentId: 'pay_second_conflict',
            amount: order.totalPaise,
          })
        ),
      });
      expect(conflictRes.status).toBe(200);
      expect(conflictRes.body.data.status).toBe('IGNORED');

      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      ordDoc = await Order.findById(order.id).lean();
      expect(payDoc.razorpayPaymentId).toBe('pay_legit');
      expect(ordDoc.needsManualReview).toBe(true);
    });
  });

  describe('Late payments, orphan orders & cancellation policy', () => {
    it('keeps a CANCELLED order cancelled and marks REFUND_PENDING + needsManualReview on late capture', async () => {
      const { customer, order, variant, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'cancel1@test.com',
        sku: 'WH-CAN-1',
      });

      const cancelRes = await request(app)
        .post(`/api/v1/orders/${order.id}/cancel`)
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ reason: 'Changed mind' });
      expect(cancelRes.status).toBe(200);

      const capRes = await sendSignedWebhook({
        eventId: 'evt_late_cancelled',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: rzpOrderId,
            paymentId: 'pay_late_cancelled',
            amount: order.totalPaise,
          })
        ),
      });
      expect(capRes.status).toBe(200);
      expect(capRes.body.data.status).toBe('PROCESSED');

      const ordDoc = await Order.findById(order.id).lean();
      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const freshVar = await ProductVariant.findById(variant._id).lean();

      expect(ordDoc.orderStatus).toBe('CANCELLED');
      expect(ordDoc.paymentStatus).toBe('REFUND_PENDING');
      expect(ordDoc.needsManualReview).toBe(true);
      expect(payDoc.status).toBe('CAPTURED');
      expect(payDoc.razorpayPaymentId).toBe('pay_late_cancelled');
      expect(freshVar.stockQuantity).toBe(10);
      expect(freshVar.reservedQuantity).toBe(0);
      expect(
        await InventoryTransaction.countDocuments({ orderId: order.id, type: 'COMMIT_SALE' })
      ).toBe(0);
    });

    it('reallocates and commits stock when payment captures after EXPIRED reservation and stock is still available', async () => {
      const { order, variant, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'expok@test.com',
        sku: 'WH-EXP-OK',
        stock: 5,
        quantity: 2,
      });

      await Order.updateOne(
        { _id: order.id },
        { $set: { reservationExpiresAt: new Date(Date.now() - 60_000) } }
      );
      await expireOverdueReservations();

      const afterExpire = await Order.findById(order.id).lean();
      expect(afterExpire.orderStatus).toBe('EXPIRED');
      expect(afterExpire.reservationStatus).toBe('EXPIRED');

      const capRes = await sendSignedWebhook({
        eventId: 'evt_late_expired_ok',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: rzpOrderId,
            paymentId: 'pay_late_exp_ok',
            amount: order.totalPaise,
          })
        ),
      });
      expect(capRes.status).toBe(200);
      expect(capRes.body.data.status).toBe('PROCESSED');

      const ordDoc = await Order.findById(order.id).lean();
      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const freshVar = await ProductVariant.findById(variant._id).lean();
      const ledger = await InventoryTransaction.findOne({
        orderId: order.id,
        type: 'COMMIT_SALE',
      }).lean();

      expect(ordDoc.orderStatus).toBe('CONFIRMED');
      expect(ordDoc.paymentStatus).toBe('PAID');
      expect(ordDoc.reservationStatus).toBe('COMMITTED');
      expect(payDoc.status).toBe('CAPTURED');
      expect(freshVar.stockQuantity).toBe(3);
      expect(freshVar.reservedQuantity).toBe(0);
      expect(ledger.stockDelta).toBe(-2);
      expect(ledger.reservedDelta).toBe(0);
    });

    it('keeps EXPIRED and sets REFUND_PENDING + needsManualReview when late capture arrives after stock ran out', async () => {
      const { order, variant, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'expno@test.com',
        sku: 'WH-EXP-NO',
        stock: 2,
        quantity: 2,
      });

      await Order.updateOne(
        { _id: order.id },
        { $set: { reservationExpiresAt: new Date(Date.now() - 60_000) } }
      );
      await expireOverdueReservations();

      // Another shopper buys all remaining stock
      await ProductVariant.updateOne({ _id: variant._id }, { $set: { stockQuantity: 1, reservedQuantity: 0 } });

      const capRes = await sendSignedWebhook({
        eventId: 'evt_late_expired_no_stock',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: rzpOrderId,
            paymentId: 'pay_late_exp_no',
            amount: order.totalPaise,
          })
        ),
      });
      expect(capRes.status).toBe(200);
      expect(capRes.body.data.status).toBe('PROCESSED');

      const ordDoc = await Order.findById(order.id).lean();
      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const freshVar = await ProductVariant.findById(variant._id).lean();

      expect(ordDoc.orderStatus).toBe('EXPIRED');
      expect(ordDoc.reservationStatus).toBe('EXPIRED');
      expect(ordDoc.paymentStatus).toBe('REFUND_PENDING');
      expect(ordDoc.needsManualReview).toBe(true);
      expect(payDoc.status).toBe('CAPTURED');
      expect(freshVar.stockQuantity).toBe(1);
      expect(freshVar.reservedQuantity).toBe(0);
      expect(
        await InventoryTransaction.countDocuments({ orderId: order.id, type: 'COMMIT_SALE' })
      ).toBe(0);
    });

    it('records captured payment on an orphan provider order without overwriting accepted razorpayOrderId', async () => {
      const { order, rzpOrderId } = await createInitiatedRazorpayOrder({
        email: 'orphan1@test.com',
        sku: 'WH-ORPHAN-1',
      });

      await Payment.updateOne(
        { orderId: order.id },
        { $addToSet: { orphanProviderOrderIds: 'order_ORPHAN_999' } }
      );

      const res = await sendSignedWebhook({
        eventId: 'evt_orphan_capture',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: 'order_ORPHAN_999',
            paymentId: 'pay_orphan_999',
            amount: order.totalPaise,
          })
        ),
      });
      expect(res.status).toBe(200);

      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const ordDoc = await Order.findById(order.id).lean();
      expect(payDoc.razorpayOrderId).toBe(rzpOrderId);
      expect(payDoc.orphanPaymentDetails).toHaveLength(1);
      expect(payDoc.orphanPaymentDetails[0].razorpayOrderId).toBe('order_ORPHAN_999');
      expect(payDoc.orphanPaymentDetails[0].razorpayPaymentId).toBe('pay_orphan_999');
      expect(ordDoc.needsManualReview).toBe(true);
      expect(ordDoc.paymentStatus).toBe('REFUND_PENDING');
    });
  });

  describe('Reconciliation jobs (no blind order recreation)', () => {
    it('reconciles UNKNOWN_PENDING_RECONCILIATION via razorpay.orders.all for single exact match and flags 0 or >1 matches for manual review', async () => {
      const customer = await createUserAndToken('customer', 'recinit@test.com');
      const variant = await seedVariant('WH-REC-INIT', 50000, 10);

      const order1 = (
        await request(app)
          .post('/api/v1/orders')
          .set('Authorization', `Bearer ${customer.token}`)
          .send({
            paymentMethod: 'RAZORPAY',
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          })
      ).body.data.order;

      const order2 = (
        await request(app)
          .post('/api/v1/orders')
          .set('Authorization', `Bearer ${customer.token}`)
          .send({
            paymentMethod: 'RAZORPAY',
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          })
      ).body.data.order;

      await Payment.updateMany(
        { orderId: { $in: [order1.id, order2.id] } },
        { $set: { initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION', status: 'CREATED' } }
      );

      const rzpClient = getRazorpayClient();
      const createSpy = vi.spyOn(rzpClient.orders, 'create');
      vi.spyOn(rzpClient.orders, 'all').mockImplementation(async ({ receipt }) => {
        if (receipt === order1.orderNumber) {
          return {
            items: [{ id: 'order_RECOVERED_1', receipt, amount: order1.totalPaise, currency: 'INR' }],
          };
        }
        // Ambiguous: 2 matches for order2
        return {
          items: [
            { id: 'order_DUP_A', receipt, amount: order2.totalPaise, currency: 'INR' },
            { id: 'order_DUP_B', receipt, amount: order2.totalPaise, currency: 'INR' },
          ],
        };
      });

      const result = await reconcileAmbiguousInitiations();
      expect(result.scanned).toBe(2);
      expect(result.resolvedCount).toBe(1);
      expect(result.manualReviewCount).toBe(1);
      expect(createSpy).not.toHaveBeenCalled();

      const pay1 = await Payment.findOne({ orderId: order1.id }).lean();
      expect(pay1.razorpayOrderId).toBe('order_RECOVERED_1');
      expect(pay1.initiationStatus).toBe('CREATED');
      expect(pay1.status).toBe('PENDING');

      const pay2 = await Payment.findOne({ orderId: order2.id }).lean();
      const ord2 = await Order.findById(order2.id).lean();
      expect(pay2.razorpayOrderId).toBeUndefined();
      expect(pay2.initiationStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
      expect(pay2.reconciliationLastCheckedAt).toBeTruthy();
      expect(ord2.needsManualReview).toBe(true);
    });

    it('reconciles unresolved orphanProviderOrderIds via razorpay.orders.fetchPayments without overwriting accepted razorpayOrderId', async () => {
      const { order: orderWithCap, rzpOrderId: rzpCap } = await createInitiatedRazorpayOrder({
        email: 'recorph1@test.com',
        sku: 'WH-REC-O1',
        rzpOrderId: 'order_ACC_1',
      });
      const { order: orderEmpty, rzpOrderId: rzpEmpty } = await createInitiatedRazorpayOrder({
        email: 'recorph2@test.com',
        sku: 'WH-REC-O2',
        rzpOrderId: 'order_ACC_2',
      });

      await Payment.updateOne(
        { orderId: orderWithCap.id },
        { $addToSet: { orphanProviderOrderIds: 'order_ORPH_CAP' } }
      );
      await Payment.updateOne(
        { orderId: orderEmpty.id },
        { $addToSet: { orphanProviderOrderIds: 'order_ORPH_ERR' } }
      );

      const rzpClient = getRazorpayClient();
      vi.spyOn(rzpClient.orders, 'fetchPayments').mockImplementation(async (oid) => {
        if (oid === 'order_ORPH_CAP') {
          return {
            items: [
              {
                id: 'pay_orph_cap_1',
                order_id: 'order_ORPH_CAP',
                status: 'captured',
                amount: orderWithCap.totalPaise,
                currency: 'INR',
                method: 'upi',
                captured_at: Math.floor(Date.now() / 1000),
              },
            ],
          };
        }
        throw new Error('Gateway timeout');
      });

      const res = await reconcileOrphanProviderOrders();
      expect(res.scanned).toBe(2);
      expect(res.capturedOrphansFound).toBe(1);
      expect(res.manualReviewCount).toBeGreaterThanOrEqual(1);

      const p1 = await Payment.findOne({ orderId: orderWithCap.id }).lean();
      const o1 = await Order.findById(orderWithCap.id).lean();
      expect(p1.razorpayOrderId).toBe(rzpCap);
      expect(p1.orphanPaymentDetails).toHaveLength(1);
      expect(p1.orphanPaymentDetails[0].razorpayPaymentId).toBe('pay_orph_cap_1');
      expect(o1.needsManualReview).toBe(true);
      expect(o1.paymentStatus).toBe('REFUND_PENDING');

      const p2 = await Payment.findOne({ orderId: orderEmpty.id }).lean();
      expect(p2.razorpayOrderId).toBe(rzpEmpty);
      expect(p2.reconciliationLastCheckedAt).toBeTruthy();
    });
  });

  describe('Phase 3B.2.1 — Validation, Conflicts, Orphan Liability, Pagination & Scheduler', () => {
    it('rejects missing payment ID, missing/non-integer amount, and missing/wrong currency for both payment.authorized and payment.failed', async () => {
      for (const eventType of ['payment.authorized', 'payment.failed']) {
        const tag = eventType.replace('.', '_');
        const { order, rzpOrderId } = await createInitiatedRazorpayOrder({
          email: `val-${tag}@test.com`,
          sku: `WH-VAL-${tag.toUpperCase()}`,
          rzpOrderId: `order_VAL_${tag}`,
        });

        const invalidCases = [
          {
            suffix: 'missing_pid',
            reason: 'MISSING_PAYMENT_ID',
            entity: { order_id: rzpOrderId, amount: order.totalPaise, currency: 'INR', method: 'upi' },
          },
          {
            suffix: 'missing_amt',
            reason: 'INVALID_OR_MISSING_AMOUNT',
            entity: { id: `pay_ma_${tag}`, order_id: rzpOrderId, currency: 'INR', method: 'upi' },
          },
          {
            suffix: 'non_int_amt',
            reason: 'INVALID_OR_MISSING_AMOUNT',
            entity: {
              id: `pay_nia_${tag}`,
              order_id: rzpOrderId,
              amount: order.totalPaise + 0.5,
              currency: 'INR',
              method: 'upi',
            },
          },
          {
            suffix: 'missing_cur',
            reason: 'CURRENCY_MISMATCH',
            entity: { id: `pay_mc_${tag}`, order_id: rzpOrderId, amount: order.totalPaise, method: 'upi' },
          },
          {
            suffix: 'wrong_cur',
            reason: 'CURRENCY_MISMATCH',
            entity: {
              id: `pay_wc_${tag}`,
              order_id: rzpOrderId,
              amount: order.totalPaise,
              currency: 'USD',
              method: 'upi',
            },
          },
        ];

        for (const c of invalidCases) {
          await Order.updateOne({ _id: order.id }, { $set: { needsManualReview: false } });
          const eventId = `evt_${tag}_${c.suffix}`;
          const res = await sendSignedWebhook({
            eventId,
            rawBody: JSON.stringify({
              entity: 'event',
              event: eventType,
              created_at: Math.floor(Date.now() / 1000),
              payload: { payment: { entity: c.entity } },
            }),
          });
          expect(res.status).toBe(200);
          expect(res.body.data.status).toBe('IGNORED');

          const evtDoc = await WebhookEvent.findOne({ eventId }).lean();
          expect(evtDoc.processingStatus).toBe('IGNORED');
          expect(evtDoc.lastError).toBe(c.reason);

          const ordDoc = await Order.findById(order.id).lean();
          const payDoc = await Payment.findOne({ orderId: order.id }).lean();
          expect(ordDoc.needsManualReview).toBe(true);
          expect(payDoc.status).toBe('PENDING');
          expect(payDoc.razorpayPaymentId).toBeUndefined();
        }
      }
    });

    it('enforces consistent payment-ID conflict protection across authorization, failure, same-ID retries, and concurrent attempts', async () => {
      // 1. Conflicting payment.authorized while local payment is PENDING with existing ID
      const case1 = await createInitiatedRazorpayOrder({
        email: 'conf1@test.com',
        sku: 'WH-CONF-1',
        rzpOrderId: 'order_CONF_1',
      });
      await Payment.updateOne(
        { orderId: case1.order.id },
        { $set: { razorpayPaymentId: 'pay_original_1' } }
      );
      const authConflictPending = await sendSignedWebhook({
        eventId: 'evt_conf_auth_pending',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.authorized', {
            orderId: case1.rzpOrderId,
            paymentId: 'pay_other_1',
            amount: case1.order.totalPaise,
          })
        ),
      });
      expect(authConflictPending.status).toBe(200);
      expect(authConflictPending.body.data.status).toBe('IGNORED');
      let pay1 = await Payment.findOne({ orderId: case1.order.id }).lean();
      let ord1 = await Order.findById(case1.order.id).lean();
      expect(pay1.status).toBe('PENDING');
      expect(pay1.razorpayPaymentId).toBe('pay_original_1');
      expect(ord1.needsManualReview).toBe(true);
      expect((await WebhookEvent.findOne({ eventId: 'evt_conf_auth_pending' }).lean()).lastError).toBe(
        'PAYMENT_ID_CONFLICT'
      );

      // 2. Conflicting payment.failed while local payment is PENDING with existing ID
      await Order.updateOne({ _id: case1.order.id }, { $set: { needsManualReview: false } });
      const failConflictPending = await sendSignedWebhook({
        eventId: 'evt_conf_fail_pending',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.failed', {
            orderId: case1.rzpOrderId,
            paymentId: 'pay_other_1',
            amount: case1.order.totalPaise,
          })
        ),
      });
      expect(failConflictPending.status).toBe(200);
      expect(failConflictPending.body.data.status).toBe('IGNORED');
      pay1 = await Payment.findOne({ orderId: case1.order.id }).lean();
      ord1 = await Order.findById(case1.order.id).lean();
      expect(pay1.status).toBe('PENDING');
      expect(pay1.razorpayPaymentId).toBe('pay_original_1');
      expect(ord1.needsManualReview).toBe(true);

      // 3. Same-ID authorization retry (idempotent), then conflicting failure while AUTHORIZED, then same-ID failure retry
      const authSame1 = await sendSignedWebhook({
        eventId: 'evt_same_auth_1',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.authorized', {
            orderId: case1.rzpOrderId,
            paymentId: 'pay_original_1',
            amount: case1.order.totalPaise,
          })
        ),
      });
      expect(authSame1.body.data.status).toBe('PROCESSED');
      const authSame2 = await sendSignedWebhook({
        eventId: 'evt_same_auth_2',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.authorized', {
            orderId: case1.rzpOrderId,
            paymentId: 'pay_original_1',
            amount: case1.order.totalPaise,
          })
        ),
      });
      expect(authSame2.body.data.status).toBe('PROCESSED');

      await Order.updateOne({ _id: case1.order.id }, { $set: { needsManualReview: false } });
      const failConflictAuth = await sendSignedWebhook({
        eventId: 'evt_conf_fail_auth',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.failed', {
            orderId: case1.rzpOrderId,
            paymentId: 'pay_other_2',
            amount: case1.order.totalPaise,
          })
        ),
      });
      expect(failConflictAuth.body.data.status).toBe('IGNORED');
      pay1 = await Payment.findOne({ orderId: case1.order.id }).lean();
      ord1 = await Order.findById(case1.order.id).lean();
      expect(pay1.status).toBe('AUTHORIZED');
      expect(pay1.razorpayPaymentId).toBe('pay_original_1');
      expect(ord1.needsManualReview).toBe(true);

      // Same-ID failure retry succeeds idempotently
      const failSame1 = await sendSignedWebhook({
        eventId: 'evt_same_fail_1',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.failed', {
            orderId: case1.rzpOrderId,
            paymentId: 'pay_original_1',
            amount: case1.order.totalPaise,
          })
        ),
      });
      expect(failSame1.body.data.status).toBe('PROCESSED');
      const failSame2 = await sendSignedWebhook({
        eventId: 'evt_same_fail_2',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.failed', {
            orderId: case1.rzpOrderId,
            paymentId: 'pay_original_1',
            amount: case1.order.totalPaise,
          })
        ),
      });
      expect(failSame2.body.data.status).toBe('PROCESSED');
      pay1 = await Payment.findOne({ orderId: case1.order.id }).lean();
      expect(pay1.status).toBe('FAILED');
      expect(pay1.razorpayPaymentId).toBe('pay_original_1');

      // 4. Concurrent different-ID authorization attempts -> exactly 1 wins, loser records PAYMENT_ID_CONFLICT
      const case2 = await createInitiatedRazorpayOrder({
        email: 'conf2@test.com',
        sku: 'WH-CONF-2',
        rzpOrderId: 'order_CONF_2',
      });
      const [c1, c2] = await Promise.all([
        sendSignedWebhook({
          eventId: 'evt_conc_auth_a',
          rawBody: JSON.stringify(
            buildPaymentPayload('payment.authorized', {
              orderId: case2.rzpOrderId,
              paymentId: 'pay_conc_a',
              amount: case2.order.totalPaise,
            })
          ),
        }),
        sendSignedWebhook({
          eventId: 'evt_conc_auth_b',
          rawBody: JSON.stringify(
            buildPaymentPayload('payment.authorized', {
              orderId: case2.rzpOrderId,
              paymentId: 'pay_conc_b',
              amount: case2.order.totalPaise,
            })
          ),
        }),
      ]);
      const statuses = [c1.body.data.status, c2.body.data.status].sort();
      expect(statuses).toEqual(['IGNORED', 'PROCESSED']);

      const pay2 = await Payment.findOne({ orderId: case2.order.id }).lean();
      const ord2 = await Order.findById(case2.order.id).lean();
      expect(pay2.status).toBe('AUTHORIZED');
      expect(['pay_conc_a', 'pay_conc_b']).toContain(pay2.razorpayPaymentId);
      expect(ord2.needsManualReview).toBe(true);
    });

    it('preserves unrelated needsManualReview flags when reconcileAmbiguousInitiations attaches a matching provider order', async () => {
      const customer = await createUserAndToken('customer', 'keepflag@test.com');
      const variant = await seedVariant('WH-KEEP-FLAG', 50000, 5);
      const order = (
        await request(app)
          .post('/api/v1/orders')
          .set('Authorization', `Bearer ${customer.token}`)
          .send({
            paymentMethod: 'RAZORPAY',
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          })
      ).body.data.order;

      await Order.updateOne({ _id: order.id }, { $set: { needsManualReview: true } });
      await Payment.updateOne(
        { orderId: order.id },
        { $set: { initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION', status: 'CREATED' } }
      );

      const rzpClient = getRazorpayClient();
      vi.spyOn(rzpClient.orders, 'all').mockResolvedValueOnce({
        items: [
          {
            id: 'order_ATTACH_KEEP',
            receipt: order.orderNumber,
            amount: order.totalPaise,
            currency: 'INR',
          },
        ],
      });

      const res = await reconcileAmbiguousInitiations();
      expect(res.resolvedCount).toBe(1);

      const freshPay = await Payment.findOne({ orderId: order.id }).lean();
      const freshOrd = await Order.findById(order.id).lean();
      expect(freshPay.razorpayOrderId).toBe('order_ATTACH_KEEP');
      expect(freshOrd.needsManualReview).toBe(true);
    });

    it('tracks orphan captured-payment refund liability independently without duplicating or overwriting accepted identifiers', async () => {
      // Case A: accepted order still unpaid
      const unpaid = await createInitiatedRazorpayOrder({
        email: 'orph-unpaid@test.com',
        sku: 'WH-ORPH-U',
        rzpOrderId: 'order_ACC_U',
      });
      await Payment.updateOne(
        { orderId: unpaid.order.id },
        { $addToSet: { orphanProviderOrderIds: 'order_ORPH_U' } }
      );

      // Orphan authorized first (refundStatus: NONE), then captured (upgraded in place to PENDING_REVIEW)
      await sendSignedWebhook({
        eventId: 'evt_orph_u_auth',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.authorized', {
            orderId: 'order_ORPH_U',
            paymentId: 'pay_orph_u',
            amount: unpaid.order.totalPaise,
          })
        ),
      });
      let pU = await Payment.findOne({ orderId: unpaid.order.id }).lean();
      expect(pU.orphanPaymentDetails).toHaveLength(1);
      expect(pU.orphanPaymentDetails[0].refundStatus).toBe('NONE');

      await sendSignedWebhook({
        eventId: 'evt_orph_u_cap_1',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: 'order_ORPH_U',
            paymentId: 'pay_orph_u',
            amount: unpaid.order.totalPaise,
          })
        ),
      });
      // Duplicate orphan capture with a different eventId
      await sendSignedWebhook({
        eventId: 'evt_orph_u_cap_2',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: 'order_ORPH_U',
            paymentId: 'pay_orph_u',
            amount: unpaid.order.totalPaise,
          })
        ),
      });

      pU = await Payment.findOne({ orderId: unpaid.order.id }).lean();
      const oU = await Order.findById(unpaid.order.id).lean();
      expect(pU.razorpayOrderId).toBe('order_ACC_U');
      expect(pU.razorpayPaymentId).toBeUndefined();
      expect(pU.orphanPaymentDetails).toHaveLength(1);
      expect(pU.orphanPaymentDetails[0].status).toBe('captured');
      expect(pU.orphanPaymentDetails[0].refundStatus).toBe('PENDING_REVIEW');
      expect(oU.paymentStatus).toBe('REFUND_PENDING');
      expect(oU.needsManualReview).toBe(true);

      // Case B: accepted payment already PAID / CAPTURED; orphan also captures
      const paid = await createInitiatedRazorpayOrder({
        email: 'orph-paid@test.com',
        sku: 'WH-ORPH-P',
        rzpOrderId: 'order_ACC_P',
      });
      await sendSignedWebhook({
        eventId: 'evt_acc_p_cap',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: 'order_ACC_P',
            paymentId: 'pay_acc_p',
            amount: paid.order.totalPaise,
          })
        ),
      });
      await Payment.updateOne(
        { orderId: paid.order.id },
        { $addToSet: { orphanProviderOrderIds: 'order_ORPH_P' } }
      );
      await sendSignedWebhook({
        eventId: 'evt_orph_p_cap_1',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: 'order_ORPH_P',
            paymentId: 'pay_orph_p',
            amount: paid.order.totalPaise,
          })
        ),
      });

      // Repeated reconciliation must NOT duplicate orphanPaymentDetails or alter accepted payment
      const rzpClient = getRazorpayClient();
      vi.spyOn(rzpClient.orders, 'fetchPayments').mockImplementation(async (oid) => {
        if (oid === 'order_ORPH_P') {
          return {
            items: [
              {
                id: 'pay_orph_p',
                order_id: 'order_ORPH_P',
                status: 'captured',
                amount: paid.order.totalPaise,
                currency: 'INR',
                method: 'card',
                captured_at: Math.floor(Date.now() / 1000),
              },
            ],
          };
        }
        return { items: [] };
      });
      await reconcileOrphanProviderOrders();
      await reconcileOrphanProviderOrders();

      const pP = await Payment.findOne({ orderId: paid.order.id }).lean();
      const oP = await Order.findById(paid.order.id).lean();
      expect(pP.razorpayOrderId).toBe('order_ACC_P');
      expect(pP.razorpayPaymentId).toBe('pay_acc_p');
      expect(pP.status).toBe('CAPTURED');
      expect(pP.refundStatus).toBe('NONE');
      expect(pP.orphanPaymentDetails).toHaveLength(1);
      expect(pP.orphanPaymentDetails[0].razorpayOrderId).toBe('order_ORPH_P');
      expect(pP.orphanPaymentDetails[0].razorpayPaymentId).toBe('pay_orph_p');
      expect(pP.orphanPaymentDetails[0].refundStatus).toBe('PENDING_REVIEW');
      expect(oP.paymentStatus).toBe('PAID');
      expect(oP.needsManualReview).toBe(true);
    });

    it('uses bounded pagination in reconcileAmbiguousInitiations for later-page matches, cross-page ambiguity, and exhausted limits', async () => {
      const customer = await createUserAndToken('customer', 'paging@test.com');
      const variant = await seedVariant('WH-PAGE-1', 40000, 10);

      const makePendingOrder = async () => {
        const order = (
          await request(app)
            .post('/api/v1/orders')
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
              paymentMethod: 'RAZORPAY',
              items: [{ variantId: variant._id.toString(), quantity: 1 }],
            })
        ).body.data.order;
        await Payment.updateOne(
          { orderId: order.id },
          { $set: { initiationStatus: 'UNKNOWN_PENDING_RECONCILIATION', status: 'CREATED' } }
        );
        return order;
      };

      const orderLaterPage = await makePendingOrder();
      const orderAmbiguous = await makePendingOrder();
      const orderExhausted = await makePendingOrder();

      const rzpClient = getRazorpayClient();
      const createSpy = vi.spyOn(rzpClient.orders, 'create');
      vi.spyOn(rzpClient.orders, 'all').mockImplementation(async ({ receipt, skip, count }) => {
        if (receipt === orderLaterPage.orderNumber) {
          if (skip === 0) {
            return {
              items: [
                { id: 'order_noise_1', receipt: 'OTHER-1', amount: 100, currency: 'INR' },
                { id: 'order_noise_2', receipt: 'OTHER-2', amount: 100, currency: 'INR' },
              ],
            };
          }
          return {
            items: [
              {
                id: 'order_PAGE_2_MATCH',
                receipt: orderLaterPage.orderNumber,
                amount: orderLaterPage.totalPaise,
                currency: 'INR',
              },
            ],
          };
        }

        if (receipt === orderAmbiguous.orderNumber) {
          if (skip === 0) {
            return {
              items: [
                {
                  id: 'order_AMB_P1',
                  receipt: orderAmbiguous.orderNumber,
                  amount: orderAmbiguous.totalPaise,
                  currency: 'INR',
                },
                { id: 'order_noise_3', receipt: 'OTHER-3', amount: 100, currency: 'INR' },
              ],
            };
          }
          return {
            items: [
              {
                id: 'order_AMB_P2',
                receipt: orderAmbiguous.orderNumber,
                amount: orderAmbiguous.totalPaise,
                currency: 'INR',
              },
            ],
          };
        }

        // Always full pages -> exceeds maxPages, cannot prove uniqueness
        return {
          items: Array.from({ length: count }, (_, idx) => ({
            id: `order_EXH_${skip + idx}`,
            receipt: idx === 0 && skip === 0 ? orderExhausted.orderNumber : 'OTHER-EXH',
            amount: orderExhausted.totalPaise,
            currency: 'INR',
          })),
        };
      });

      const res = await reconcileAmbiguousInitiations({ pageSize: 2, maxPages: 2 });
      expect(res.scanned).toBe(3);
      expect(res.resolvedCount).toBe(1);
      expect(res.manualReviewCount).toBe(2);
      expect(createSpy).not.toHaveBeenCalled();

      expect((await Payment.findOne({ orderId: orderLaterPage.id }).lean()).razorpayOrderId).toBe(
        'order_PAGE_2_MATCH'
      );
      expect((await Payment.findOne({ orderId: orderAmbiguous.id }).lean()).razorpayOrderId).toBeUndefined();
      expect((await Order.findById(orderAmbiguous.id).lean()).needsManualReview).toBe(true);
      expect((await Payment.findOne({ orderId: orderExhausted.id }).lean()).razorpayOrderId).toBeUndefined();
      expect((await Order.findById(orderExhausted.id).lean()).needsManualReview).toBe(true);
    });

    it('manages scheduler start/stop lifecycle, awaits in-flight runs on stop, prevents overlaps, and isolates task failures', async () => {
      let releaseFirst;
      const firstStarted = new Promise((resolve) => {
        // resolved when task 1 begins
        releaseFirst = resolve;
      });
      let unblockFirst;
      const firstGate = new Promise((resolve) => {
        unblockFirst = resolve;
      });
      const executions = [];

      const scheduler = createReconciliationScheduler({
        intervalMs: 60_000,
        tasks: [
          {
            name: 'slowTask',
            run: async () => {
              executions.push('slow-start');
              releaseFirst();
              await firstGate;
              executions.push('slow-end');
              throw new Error('simulated task failure');
            },
          },
          {
            name: 'followupTask',
            run: async () => {
              executions.push('followup');
              return { ok: true };
            },
          },
        ],
      });

      expect(scheduler.start()).toBe(true);
      expect(scheduler.start()).toBe(false); // idempotent start
      expect(scheduler.isStarted()).toBe(true);

      const firstPromise = scheduler.triggerRun();
      await firstStarted;
      expect(scheduler.isRunning()).toBe(true);

      // Overlapping trigger must be skipped
      const overlapResult = await scheduler.triggerRun();
      expect(overlapResult).toEqual({ skipped: 'overlap' });
      expect(scheduler.getSkippedOverlaps()).toBe(1);

      // stop() waits for active run to finish before resolving
      let stopResolved = false;
      const stopPromise = scheduler.stop().then(() => {
        stopResolved = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(stopResolved).toBe(false);

      unblockFirst();
      await stopPromise;
      await firstPromise;

      expect(stopResolved).toBe(true);
      expect(scheduler.isStarted()).toBe(false);
      expect(scheduler.isRunning()).toBe(false);
      // After stop, followupTask is skipped (stopped flag) and future ticks are ignored
      expect(executions).toEqual(['slow-start', 'slow-end']);
      expect(await scheduler.triggerRun()).toEqual({ skipped: 'stopped' });

      // Task failure isolation while running normally
      const isolated = [];
      const scheduler2 = createReconciliationScheduler({
        intervalMs: 60_000,
        tasks: [
          {
            name: 'failingTask',
            run: async () => {
              isolated.push('fail');
              throw new Error('boom');
            },
          },
          {
            name: 'healthyTask',
            run: async () => {
              isolated.push('ok');
              return { processed: 1 };
            },
          },
        ],
      });
      const summary = await scheduler2.triggerRun();
      expect(isolated).toEqual(['fail', 'ok']);
      expect(summary.failingTask).toEqual({ error: 'boom' });
      expect(summary.healthyTask).toEqual({ processed: 1 });
    });

    it('rejects conflicting capture payment IDs when AUTHORIZED/PENDING and protects accepted ID under concurrent captures', async () => {
      // 1. payment.authorized stores pay_A, then payment.captured arrives with pay_B -> IGNORED, order stays PENDING_PAYMENT
      const authConflict = await createInitiatedRazorpayOrder({
        email: 'capconf1@test.com',
        sku: 'WH-CAP-CONF-1',
        rzpOrderId: 'order_CAP_CONF_1',
      });
      await sendSignedWebhook({
        eventId: 'evt_cc1_auth_a',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.authorized', {
            orderId: authConflict.rzpOrderId,
            paymentId: 'pay_A_1',
            amount: authConflict.order.totalPaise,
          })
        ),
      });

      const wrongCap = await sendSignedWebhook({
        eventId: 'evt_cc1_cap_b',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: authConflict.rzpOrderId,
            paymentId: 'pay_B_1',
            amount: authConflict.order.totalPaise,
          })
        ),
      });
      expect(wrongCap.status).toBe(200);
      expect(wrongCap.body.data.status).toBe('IGNORED');

      const evtDoc = await WebhookEvent.findOne({ eventId: 'evt_cc1_cap_b' }).lean();
      expect(evtDoc.lastError).toBe('PAYMENT_ID_CONFLICT');
      let payDoc = await Payment.findOne({ orderId: authConflict.order.id }).lean();
      let ordDoc = await Order.findById(authConflict.order.id).lean();
      expect(payDoc.razorpayPaymentId).toBe('pay_A_1');
      expect(payDoc.status).toBe('AUTHORIZED');
      expect(ordDoc.paymentStatus).toBe('PENDING');
      expect(ordDoc.orderStatus).toBe('PENDING_PAYMENT');
      expect(ordDoc.needsManualReview).toBe(true);
      expect(
        await InventoryTransaction.countDocuments({
          orderId: authConflict.order.id,
          type: 'COMMIT_SALE',
        })
      ).toBe(0);

      // 2. payment.authorized stores pay_A, followed by payment.captured with pay_A -> succeeds normally
      const rightCap = await sendSignedWebhook({
        eventId: 'evt_cc1_cap_a',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: authConflict.rzpOrderId,
            paymentId: 'pay_A_1',
            amount: authConflict.order.totalPaise,
          })
        ),
      });
      expect(rightCap.status).toBe(200);
      expect(rightCap.body.data.status).toBe('PROCESSED');

      payDoc = await Payment.findOne({ orderId: authConflict.order.id }).lean();
      ordDoc = await Order.findById(authConflict.order.id).lean();
      expect(payDoc.razorpayPaymentId).toBe('pay_A_1');
      expect(payDoc.status).toBe('CAPTURED');
      expect(ordDoc.paymentStatus).toBe('PAID');
      expect(ordDoc.orderStatus).toBe('CONFIRMED');
      expect(
        await InventoryTransaction.countDocuments({
          orderId: authConflict.order.id,
          type: 'COMMIT_SALE',
        })
      ).toBe(1);

      // Repeated conflicting capture after CAPTURED still ignored and preserves pay_A_1
      const repeatWrongCap = await sendSignedWebhook({
        eventId: 'evt_cc1_cap_c',
        rawBody: JSON.stringify(
          buildPaymentPayload('payment.captured', {
            orderId: authConflict.rzpOrderId,
            paymentId: 'pay_C_1',
            amount: authConflict.order.totalPaise,
          })
        ),
      });
      expect(repeatWrongCap.body.data.status).toBe('IGNORED');
      expect((await Payment.findOne({ orderId: authConflict.order.id }).lean()).razorpayPaymentId).toBe(
        'pay_A_1'
      );

      // 3. Concurrent different-ID captures when no payment ID exists yet -> exactly one wins, loser is IGNORED
      const conc = await createInitiatedRazorpayOrder({
        email: 'capconc@test.com',
        sku: 'WH-CAP-CONC',
        rzpOrderId: 'order_CAP_CONC',
      });
      const [cap1, cap2] = await Promise.all([
        sendSignedWebhook({
          eventId: 'evt_cap_conc_a',
          rawBody: JSON.stringify(
            buildPaymentPayload('payment.captured', {
              orderId: conc.rzpOrderId,
              paymentId: 'pay_cap_conc_a',
              amount: conc.order.totalPaise,
            })
          ),
        }),
        sendSignedWebhook({
          eventId: 'evt_cap_conc_b',
          rawBody: JSON.stringify(
            buildPaymentPayload('payment.captured', {
              orderId: conc.rzpOrderId,
              paymentId: 'pay_cap_conc_b',
              amount: conc.order.totalPaise,
            })
          ),
        }),
      ]);
      expect([cap1.body.data.status, cap2.body.data.status].sort()).toEqual(['IGNORED', 'PROCESSED']);

      const concPay = await Payment.findOne({ orderId: conc.order.id }).lean();
      const concOrd = await Order.findById(conc.order.id).lean();
      expect(concPay.status).toBe('CAPTURED');
      expect(['pay_cap_conc_a', 'pay_cap_conc_b']).toContain(concPay.razorpayPaymentId);
      expect(concOrd.paymentStatus).toBe('PAID');
      expect(concOrd.needsManualReview).toBe(true);
      expect(
        await InventoryTransaction.countDocuments({
          orderId: conc.order.id,
          type: 'COMMIT_SALE',
        })
      ).toBe(1);
    });

    it('schedules expireOverdueReservations in the default scheduler with configured batchSize, overlap prevention, and graceful shutdown wait', async () => {
      const { order, variant } = await createInitiatedRazorpayOrder({
        email: 'schedexp@test.com',
        sku: 'WH-SCHED-EXP',
        stock: 5,
        quantity: 2,
      });
      await Order.updateOne(
        { _id: order.id },
        { $set: { reservationExpiresAt: new Date(Date.now() - 60_000) } }
      );

      let releaseExpiry;
      const expiryStarted = new Promise((resolve) => {
        releaseExpiry = resolve;
      });
      let unblockExpiry;
      const expiryGate = new Promise((resolve) => {
        unblockExpiry = resolve;
      });

      const originalExpire = expireReservationsJob.expireOverdueReservations;
      const expireSpy = vi
        .spyOn(expireReservationsJob, 'expireOverdueReservations')
        .mockImplementationOnce(async (opts) => {
          releaseExpiry();
          await expiryGate;
          return originalExpire(opts);
        });

      const scheduler = createReconciliationScheduler({
        intervalMs: 60_000,
        batchSize: 7,
      });

      const runPromise = scheduler.triggerRun();
      await expiryStarted;
      expect(expireSpy).toHaveBeenCalledTimes(1);
      expect(expireSpy).toHaveBeenCalledWith({ batchSize: 7 });

      // Overlapping cycle is skipped while expiry runs
      expect(await scheduler.triggerRun()).toEqual({ skipped: 'overlap' });
      expect(scheduler.getSkippedOverlaps()).toBe(1);

      let stopped = false;
      const stopPromise = scheduler.stop().then(() => {
        stopped = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(stopped).toBe(false);

      unblockExpiry();
      await stopPromise;
      const summary = await runPromise;

      expect(stopped).toBe(true);
      expect(summary.expireOverdueReservations).toEqual({
        scanned: 1,
        expiredCount: 1,
        skippedCount: 0,
      });

      const freshOrder = await Order.findById(order.id).lean();
      const freshVar = await ProductVariant.findById(variant._id).lean();
      expect(freshOrder.orderStatus).toBe('EXPIRED');
      expect(freshOrder.reservationStatus).toBe('EXPIRED');
      expect(freshVar.reservedQuantity).toBe(0);
    });
  });
});
