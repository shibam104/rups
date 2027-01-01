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
import * as reconcileJob from '../src/jobs/reconcilePayments.job.js';
import { reconcileRefunds } from '../src/jobs/reconcilePayments.job.js';
import { initiateAdminRefund } from '../src/modules/payments/refund.service.js';
import { createReconciliationScheduler } from '../src/jobs/scheduler.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

function signWebhook(rawBuffer) {
  return crypto
    .createHmac('sha256', getEnv().RAZORPAY_WEBHOOK_SECRET)
    .update(rawBuffer)
    .digest('hex');
}

function sendSignedWebhook({ eventId, payload }) {
  const rawStr = JSON.stringify(payload);
  return request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('x-razorpay-event-id', eventId)
    .set('x-razorpay-signature', signWebhook(Buffer.from(rawStr, 'utf8')))
    .send(rawStr);
}

function buildRefundProcessedPayload({
  refundId,
  paymentId,
  amount,
  currency = 'INR',
  receipt,
  notes,
}) {
  return {
    entity: 'event',
    event: 'refund.processed',
    created_at: Math.floor(Date.now() / 1000),
    payload: {
      refund: {
        entity: {
          id: refundId,
          payment_id: paymentId,
          amount,
          currency,
          status: 'processed',
          ...(receipt !== undefined ? { receipt } : {}),
          ...(notes !== undefined ? { notes } : {}),
          created_at: Math.floor(Date.now() / 1000),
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

async function seedVariant(sku = 'REF-SKU-1', pricePaise = 60000, stock = 10) {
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
    description: 'Refund test product',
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

async function createCapturedRazorpayOrder({
  email = 'refcust@test.com',
  sku = 'REF-1',
  pricePaise = 60000,
  stock = 10,
  quantity = 2,
  rzpOrderId = 'order_REF_1',
  rzpPaymentId = 'pay_REF_1',
} = {}) {
  const customer = await createUserAndToken('customer', email);
  const variant = await seedVariant(sku, pricePaise, stock);

  const order = (
    await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        paymentMethod: 'RAZORPAY',
        items: [{ variantId: variant._id.toString(), quantity }],
      })
  ).body.data.order;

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

  const capRes = await sendSignedWebhook({
    eventId: `evt_cap_${rzpPaymentId}`,
    payload: {
      entity: 'event',
      event: 'payment.captured',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: {
            id: rzpPaymentId,
            order_id: rzpOrderId,
            amount: order.totalPaise,
            currency: 'INR',
            method: 'upi',
            status: 'captured',
            captured_at: Math.floor(Date.now() / 1000),
          },
        },
      },
    },
  });
  expect(capRes.status).toBe(200);

  return { customer, variant, order, rzpOrderId, rzpPaymentId };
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

describe('Phase 3B.3 — Razorpay Refund Lifecycle', () => {
  describe('Authorization, validation & eligibility', () => {
    it('enforces admin-only refund access, rejects client amount/paymentId/status fields, and blocks ineligible orders', async () => {
      const admin = await createUserAndToken('admin', 'refadmin@test.com');
      const staff = await createUserAndToken('staff', 'refstaff@test.com');
      const { customer, variant, order } = await createCapturedRazorpayOrder({
        email: 'refauth@test.com',
        sku: 'REF-AUTH',
      });

      // Unauthenticated / customer / staff denied
      expect(
        (await request(app).post(`/api/v1/admin/orders/${order.id}/refund`).send({ reason: 'Test' }))
          .status
      ).toBe(401);
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${order.id}/refund`)
            .set('Authorization', `Bearer ${customer.token}`)
            .send({ reason: 'Test' })
        ).status
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${order.id}/refund`)
            .set('Authorization', `Bearer ${staff.token}`)
            .send({ reason: 'Test' })
        ).status
      ).toBe(403);

      // Client cannot supply amountPaise, razorpayPaymentId, or refundStatus (strict Zod)
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${order.id}/refund`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ reason: 'Partial hack', amountPaise: 100 })
        ).status
      ).toBe(422);
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${order.id}/refund`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ reason: 'Spoof id', razorpayPaymentId: 'pay_spoof' })
        ).status
      ).toBe(422);
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${order.id}/refund`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ reason: 'One orphan field', orphanOrderId: 'order_ONLY' })
        ).status
      ).toBe(422);

      // PAY_AT_STORE rejected
      const storeOrder = (
        await request(app)
          .post('/api/v1/orders')
          .set('Authorization', `Bearer ${customer.token}`)
          .send({
            paymentMethod: 'PAY_AT_STORE',
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          })
      ).body.data.order;
      const storeRefund = await request(app)
        .post(`/api/v1/admin/orders/${storeOrder.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Cannot refund cash online' });
      expect(storeRefund.status).toBe(400);
      expect(storeRefund.body.error.code).toBe('INVALID_PAYMENT_METHOD');

      // Non-captured / in-progress / already refunded blocked
      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      for (const badState of [
        { patch: { status: 'PENDING' }, code: 'PAYMENT_NOT_REFUNDABLE' },
        { patch: { status: 'AUTHORIZED' }, code: 'PAYMENT_NOT_REFUNDABLE' },
        { patch: { status: 'CAPTURED', refundStatus: 'REQUESTED' }, code: 'REFUND_ALREADY_IN_PROGRESS' },
        { patch: { status: 'CAPTURED', refundStatus: 'PROCESSING' }, code: 'REFUND_ALREADY_IN_PROGRESS' },
        { patch: { status: 'REFUNDED', refundStatus: 'PROCESSED' }, code: 'PAYMENT_ALREADY_REFUNDED' },
      ]) {
        await Payment.updateOne({ _id: payDoc._id }, { $set: badState.patch });
        const res = await request(app)
          .post(`/api/v1/admin/orders/${order.id}/refund`)
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ reason: 'Eligibility check' });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe(badState.code);
      }
    });
  });

  describe('Accepted-payment refund creation, concurrency & provider outcomes', () => {
    it('persists REQUESTED before provider call, transitions to PROCESSING, blocks concurrent duplicates, and never restocks inventory', async () => {
      const admin = await createUserAndToken('admin', 'refok@test.com');
      const { variant, order, rzpPaymentId } = await createCapturedRazorpayOrder({
        email: 'refok-c@test.com',
        sku: 'REF-OK',
        stock: 10,
        quantity: 2,
      });

      let sawPersistedRequest = false;
      let releaseRefund;
      const refundGate = new Promise((resolve) => {
        releaseRefund = resolve;
      });
      let markStarted;
      const refundStarted = new Promise((resolve) => {
        markStarted = resolve;
      });

      const rzpClient = getRazorpayClient();
      const refundSpy = vi
        .spyOn(rzpClient.payments, 'refund')
        .mockImplementationOnce(async (pid, params) => {
          const midPay = await Payment.findOne({ orderId: order.id }).lean();
          sawPersistedRequest =
            midPay.refundStatus === 'REQUESTED' &&
            midPay.refundIdempotencyKey === params.receipt &&
            params.amount === order.totalPaise &&
            pid === rzpPaymentId;
          markStarted();
          await refundGate;
          return {
            id: 'rfnd_OK_1',
            payment_id: rzpPaymentId,
            amount: order.totalPaise,
            currency: 'INR',
            status: 'processed',
          };
        });

      const req1 = request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Customer cancelled before pickup' })
        .then((r) => r);

      await refundStarted;
      expect(sawPersistedRequest).toBe(true);

      // Concurrent duplicate must fail 409 without calling provider a second time
      const req2 = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Duplicate click' });
      expect(req2.status).toBe(409);
      expect(req2.body.error.code).toBe('REFUND_ALREADY_IN_PROGRESS');
      expect(refundSpy).toHaveBeenCalledTimes(1);

      releaseRefund();
      const res1 = await req1;
      expect(res1.status).toBe(202);
      expect(res1.body.data.refundStatus).toBe('PROCESSING');
      expect(res1.body.data.razorpayRefundId).toBe('rfnd_OK_1');
      expect(res1.body.data.orderPaymentStatus).toBe('REFUND_PENDING');

      // PAY-001: HTTP-authenticated admin ID MUST be persisted on accepted-payment refund
      const persistedAcceptedPay = await Payment.findOne({ orderId: order.id }).lean();
      expect(persistedAcceptedPay.refundRequestedBy).toBeTruthy();
      expect(persistedAcceptedPay.refundRequestedBy.toString()).toBe(admin.user._id.toString());

      // Inventory MUST NOT be restocked by refund initiation!
      const freshVar = await ProductVariant.findById(variant._id).lean();
      expect(freshVar.stockQuantity).toBe(8);
      expect(freshVar.reservedQuantity).toBe(0);
      expect(
        await InventoryTransaction.countDocuments({ orderId: order.id, type: 'RETURN_RESTOCK' })
      ).toBe(0);
    });

    it('handles definitive 4xx rejection (FAILED, retryable) and ambiguous timeout/5xx (UNKNOWN_PENDING_RECONCILIATION, no blind retry)', async () => {
      const admin = await createUserAndToken('admin', 'reffail@test.com');
      const { order } = await createCapturedRazorpayOrder({
        email: 'reffail-c@test.com',
        sku: 'REF-FAIL',
      });

      const rzpClient = getRazorpayClient();
      // 1. Definitive 4xx -> FAILED (502)
      vi.spyOn(rzpClient.payments, 'refund').mockRejectedValueOnce({
        statusCode: 400,
        error: { description: 'Refund window expired' },
      });
      const defFail = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Retryable failure test' });
      expect(defFail.status).toBe(502);
      expect(defFail.body.error.code).toBe('REFUND_PROVIDER_REJECTED');

      let payDoc = await Payment.findOne({ orderId: order.id }).lean();
      expect(payDoc.refundStatus).toBe('FAILED');
      expect(payDoc.refundAttemptCount).toBe(1);

      // 2. Retry after FAILED hits timeout -> UNKNOWN_PENDING_RECONCILIATION (503)
      const timeoutErr = new Error('socket hang up');
      timeoutErr.code = 'ETIMEDOUT';
      vi.spyOn(rzpClient.payments, 'refund').mockRejectedValueOnce(timeoutErr);
      const ambig = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Second attempt times out' });
      expect(ambig.status).toBe(503);
      expect(ambig.body.error.code).toBe('REFUND_OUTCOME_AMBIGUOUS');

      payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const ordDoc = await Order.findById(order.id).lean();
      expect(payDoc.refundStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
      expect(ordDoc.needsManualReview).toBe(true);

      // 3. Blind retry MUST be blocked even with confirmRetryAfterReconciliation=true before reconciliation runs!
      const blind1 = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Blind retry' });
      expect(blind1.status).toBe(409);
      expect(blind1.body.error.code).toBe('REFUND_PENDING_RECONCILIATION');

      const blind2 = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Unreconciled confirm', confirmRetryAfterReconciliation: true });
      expect(blind2.status).toBe(409);
      expect(blind2.body.error.code).toBe('REFUND_PENDING_RECONCILIATION');

      // 4. Safe reconciliation finds 0 refunds, sets refundLastCheckedAt -> explicit admin retry now succeeds!
      vi.spyOn(rzpClient.payments, 'fetchMultipleRefund').mockResolvedValueOnce({ items: [] });
      await reconcileRefunds();
      payDoc = await Payment.findOne({ orderId: order.id }).lean();
      expect(payDoc.refundLastCheckedAt).toBeTruthy();
      expect(payDoc.refundStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');

      // Still blocked without explicit confirmation flag
      const noConfirm = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Missing confirmation' });
      expect(noConfirm.status).toBe(409);

      // Explicit admin retry with 5xx also keeps UNKNOWN_PENDING_RECONCILIATION; then explicit retry succeeds
      vi.spyOn(rzpClient.payments, 'refund').mockRejectedValueOnce({
        statusCode: 503,
        error: { description: 'Gateway unavailable' },
      });
      const srvErr = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Explicit retry 503', confirmRetryAfterReconciliation: true });
      expect(srvErr.status).toBe(503);

      vi.spyOn(rzpClient.payments, 'refund').mockResolvedValueOnce({
        id: 'rfnd_AFTER_REC',
        payment_id: payDoc.razorpayPaymentId,
        amount: order.totalPaise,
        currency: 'INR',
        status: 'pending',
      });
      const retryOk = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Final explicit retry', confirmRetryAfterReconciliation: true });
      expect(retryOk.status).toBe(202);
      expect(retryOk.body.data.razorpayRefundId).toBe('rfnd_AFTER_REC');
      expect(retryOk.body.data.refundStatus).toBe('PROCESSING');
    });
  });

  describe('refund.processed webhook (accepted & orphan)', () => {
    it('finalizes accepted refund idempotently, preserves CANCELLED/COLLECTED & stock, and rejects invalid/conflicting events', async () => {
      const admin = await createUserAndToken('admin', 'refwh@test.com');
      const { variant, order, rzpPaymentId } = await createCapturedRazorpayOrder({
        email: 'refwh-c@test.com',
        sku: 'REF-WH',
        stock: 5,
        quantity: 1,
      });

      // Simulate order cancelled prior to refund (remains CANCELLED)
      await Order.updateOne({ _id: order.id }, { $set: { orderStatus: 'CANCELLED' } });

      const rzpClient = getRazorpayClient();
      vi.spyOn(rzpClient.payments, 'refund').mockResolvedValueOnce({
        id: 'rfnd_WH_1',
        payment_id: rzpPaymentId,
        amount: order.totalPaise,
        currency: 'INR',
        status: 'pending',
      });
      const init = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ reason: 'Cancelled paid order refund' });
      expect(init.status).toBe(202);

      // Invalid amount, wrong currency, conflicting refund ID, unknown payment ID
      const badAmt = await sendSignedWebhook({
        eventId: 'evt_rfnd_bad_amt',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_WH_1',
          paymentId: rzpPaymentId,
          amount: order.totalPaise - 100,
        }),
      });
      expect(badAmt.body.data.status).toBe('IGNORED');

      const badCur = await sendSignedWebhook({
        eventId: 'evt_rfnd_bad_cur',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_WH_1',
          paymentId: rzpPaymentId,
          amount: order.totalPaise,
          currency: 'USD',
        }),
      });
      expect(badCur.body.data.status).toBe('IGNORED');

      const badId = await sendSignedWebhook({
        eventId: 'evt_rfnd_conflict',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_OTHER',
          paymentId: rzpPaymentId,
          amount: order.totalPaise,
        }),
      });
      expect(badId.body.data.status).toBe('IGNORED');
      expect((await WebhookEvent.findOne({ eventId: 'evt_rfnd_conflict' }).lean()).lastError).toBe(
        'REFUND_ID_CONFLICT'
      );

      const unknown = await sendSignedWebhook({
        eventId: 'evt_rfnd_unknown',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_UNKNOWN',
          paymentId: 'pay_UNKNOWN',
          amount: 1000,
        }),
      });
      expect(unknown.body.data.status).toBe('IGNORED');

      // Valid refund.processed finalizes payment & order
      const ok1 = await sendSignedWebhook({
        eventId: 'evt_rfnd_ok_1',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_WH_1',
          paymentId: rzpPaymentId,
          amount: order.totalPaise,
        }),
      });
      expect(ok1.status).toBe(200);
      expect(ok1.body.data.status).toBe('PROCESSED');

      // Duplicate delivery (same eventId & new eventId) is idempotent
      const dupSame = await sendSignedWebhook({
        eventId: 'evt_rfnd_ok_1',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_WH_1',
          paymentId: rzpPaymentId,
          amount: order.totalPaise,
        }),
      });
      expect(dupSame.body.data.duplicate).toBe(true);

      const dupNew = await sendSignedWebhook({
        eventId: 'evt_rfnd_ok_2',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_WH_1',
          paymentId: rzpPaymentId,
          amount: order.totalPaise,
        }),
      });
      expect(dupNew.body.data.status).toBe('PROCESSED');

      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const ordDoc = await Order.findById(order.id).lean();
      const freshVar = await ProductVariant.findById(variant._id).lean();
      expect(payDoc.status).toBe('REFUNDED');
      expect(payDoc.refundStatus).toBe('PROCESSED');
      expect(payDoc.refundProcessedAt).toBeTruthy();
      expect(ordDoc.paymentStatus).toBe('REFUNDED');
      expect(ordDoc.orderStatus).toBe('CANCELLED');
      expect(freshVar.stockQuantity).toBe(4);
      expect(
        await InventoryTransaction.countDocuments({ orderId: order.id, type: 'RETURN_RESTOCK' })
      ).toBe(0);
    });

    it('processes independent orphan refunds without mutating accepted payment identifiers, status, or order paymentStatus', async () => {
      const admin = await createUserAndToken('admin', 'reforph@test.com');
      const { order, rzpOrderId, rzpPaymentId } = await createCapturedRazorpayOrder({
        email: 'reforph-c@test.com',
        sku: 'REF-ORPH',
        rzpOrderId: 'order_ACC_ORPH',
        rzpPaymentId: 'pay_ACC_ORPH',
      });

      await Payment.updateOne(
        { orderId: order.id },
        {
          $addToSet: { orphanProviderOrderIds: 'order_ORPH_IND' },
          $push: {
            orphanPaymentDetails: {
              razorpayOrderId: 'order_ORPH_IND',
              razorpayPaymentId: 'pay_ORPH_IND',
              amountPaise: order.totalPaise,
              currency: 'INR',
              method: 'card',
              status: 'captured',
              refundStatus: 'PENDING_REVIEW',
              capturedAt: new Date(),
              recordedAt: new Date(),
            },
          },
        }
      );

      const rzpClient = getRazorpayClient();
      vi.spyOn(rzpClient.payments, 'refund').mockResolvedValueOnce({
        id: 'rfnd_ORPH_1',
        payment_id: 'pay_ORPH_IND',
        amount: order.totalPaise,
        currency: 'INR',
        status: 'pending',
      });

      const init = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          reason: 'Refund duplicate orphan capture',
          orphanOrderId: 'order_ORPH_IND',
          orphanPaymentId: 'pay_ORPH_IND',
        });
      expect(init.status).toBe(202);
      expect(init.body.data.refundTarget).toBe('ORPHAN');
      expect(init.body.data.razorpayRefundId).toBe('rfnd_ORPH_1');
      expect(init.body.data.refundStatus).toBe('PROCESSING');

      // PAY-001: HTTP-authenticated admin ID MUST be persisted on orphan-payment refund
      const midOrphanPay = await Payment.findOne({ orderId: order.id }).lean();
      expect(midOrphanPay.orphanPaymentDetails[0].refundRequestedBy).toBeTruthy();
      expect(midOrphanPay.orphanPaymentDetails[0].refundRequestedBy.toString()).toBe(
        admin.user._id.toString()
      );

      // Duplicate orphan refund request blocked
      const dupReq = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          reason: 'Duplicate orphan refund',
          orphanOrderId: 'order_ORPH_IND',
          orphanPaymentId: 'pay_ORPH_IND',
        });
      expect(dupReq.status).toBe(409);

      // Orphan refund.processed webhook updates ONLY orphan subdocument
      const whRes = await sendSignedWebhook({
        eventId: 'evt_orph_rfnd_done',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_ORPH_1',
          paymentId: 'pay_ORPH_IND',
          amount: order.totalPaise,
        }),
      });
      expect(whRes.status).toBe(200);
      expect(whRes.body.data.status).toBe('PROCESSED');

      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const ordDoc = await Order.findById(order.id).lean();
      // Accepted payment completely untouched!
      expect(payDoc.razorpayOrderId).toBe(rzpOrderId);
      expect(payDoc.razorpayPaymentId).toBe(rzpPaymentId);
      expect(payDoc.razorpayRefundId).toBeUndefined();
      expect(payDoc.status).toBe('CAPTURED');
      expect(payDoc.refundStatus).toBe('NONE');
      expect(ordDoc.paymentStatus).toBe('PAID');
      // Orphan finalized independently!
      expect(payDoc.orphanPaymentDetails[0].razorpayRefundId).toBe('rfnd_ORPH_1');
      expect(payDoc.orphanPaymentDetails[0].refundStatus).toBe('PROCESSED');
      expect(payDoc.orphanPaymentDetails[0].refundProcessedAt).toBeTruthy();
    });

    it('rejects missing or invalid refund actor identifiers before persisting or calling Razorpay (PAY-001)', async () => {
      const { order } = await createCapturedRazorpayOrder({
        email: 'refactor@test.com',
        sku: 'REF-ACTOR',
      });
      const rzpClient = getRazorpayClient();
      const refundSpy = vi.spyOn(rzpClient.payments, 'refund');

      for (const badActor of [null, undefined, {}, { _id: '507f1f77bcf86cd799439011' }, { id: 'bad-id' }]) {
        await expect(
          initiateAdminRefund({ orderId: order.id, reason: 'Actor guard' }, badActor)
        ).rejects.toMatchObject({ code: 'AUTH_INVALID_USER', statusCode: 401 });
      }

      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      expect(payDoc.refundStatus).toBe('NONE');
      expect(payDoc.refundRequestedBy).toBeNull();
      expect(refundSpy).not.toHaveBeenCalled();
    });

    it('matches webhook arriving during UNKNOWN_PENDING_RECONCILIATION only when correlation marker matches', async () => {
      const { order, rzpPaymentId } = await createCapturedRazorpayOrder({
        email: 'refcorr@test.com',
        sku: 'REF-CORR',
      });
      await Payment.updateOne(
        { orderId: order.id },
        {
          $set: {
            refundStatus: 'UNKNOWN_PENDING_RECONCILIATION',
            refundIdempotencyKey: 'key-corr-123',
          },
        }
      );

      // Wrong correlation marker rejected
      const badMarker = await sendSignedWebhook({
        eventId: 'evt_corr_bad',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_CORR_1',
          paymentId: rzpPaymentId,
          amount: order.totalPaise,
          receipt: 'wrong-key',
        }),
      });
      expect(badMarker.body.data.status).toBe('IGNORED');

      // Matching correlation marker attaches & finalizes refund
      const okMarker = await sendSignedWebhook({
        eventId: 'evt_corr_ok',
        payload: buildRefundProcessedPayload({
          refundId: 'rfnd_CORR_1',
          paymentId: rzpPaymentId,
          amount: order.totalPaise,
          receipt: 'key-corr-123',
        }),
      });
      expect(okMarker.body.data.status).toBe('PROCESSED');
      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      expect(payDoc.status).toBe('REFUNDED');
      expect(payDoc.razorpayRefundId).toBe('rfnd_CORR_1');
    });
  });

  describe('Refund reconciliation & scheduler integration', () => {
    it('reconciles single exact match (accepted & orphan), flags 0/>1/incomplete/errored results, and never retries refund()', async () => {
      const oSingle = await createCapturedRazorpayOrder({
        email: 'recs1@test.com',
        sku: 'REF-REC-1',
        rzpOrderId: 'order_RS1',
        rzpPaymentId: 'pay_RS1',
      });
      const oMulti = await createCapturedRazorpayOrder({
        email: 'recs2@test.com',
        sku: 'REF-REC-2',
        rzpOrderId: 'order_RS2',
        rzpPaymentId: 'pay_RS2',
      });
      const oErr = await createCapturedRazorpayOrder({
        email: 'recs3@test.com',
        sku: 'REF-REC-3',
        rzpOrderId: 'order_RS3',
        rzpPaymentId: 'pay_RS3',
      });
      const oIncomplete = await createCapturedRazorpayOrder({
        email: 'recs4@test.com',
        sku: 'REF-REC-4',
        rzpOrderId: 'order_RS4',
        rzpPaymentId: 'pay_RS4',
      });
      const oOrphan = await createCapturedRazorpayOrder({
        email: 'recs5@test.com',
        sku: 'REF-REC-5',
        rzpOrderId: 'order_RS5',
        rzpPaymentId: 'pay_RS5',
      });

      await Payment.updateOne(
        { orderId: oSingle.order.id },
        { $set: { refundStatus: 'UNKNOWN_PENDING_RECONCILIATION', refundIdempotencyKey: 'k-rs1' } }
      );
      await Payment.updateOne(
        { orderId: oMulti.order.id },
        { $set: { refundStatus: 'UNKNOWN_PENDING_RECONCILIATION', refundIdempotencyKey: 'k-rs2' } }
      );
      await Payment.updateOne(
        { orderId: oErr.order.id },
        { $set: { refundStatus: 'UNKNOWN_PENDING_RECONCILIATION', refundIdempotencyKey: 'k-rs3' } }
      );
      await Payment.updateOne(
        { orderId: oIncomplete.order.id },
        { $set: { refundStatus: 'UNKNOWN_PENDING_RECONCILIATION', refundIdempotencyKey: 'k-rs4' } }
      );
      await Payment.updateOne(
        { orderId: oOrphan.order.id },
        {
          $push: {
            orphanPaymentDetails: {
              razorpayOrderId: 'order_ORPH_RS5',
              razorpayPaymentId: 'pay_ORPH_RS5',
              amountPaise: oOrphan.order.totalPaise,
              currency: 'INR',
              method: 'upi',
              status: 'captured',
              refundStatus: 'UNKNOWN_PENDING_RECONCILIATION',
              refundIdempotencyKey: 'k-orph-rs5',
              capturedAt: new Date(),
              recordedAt: new Date(),
            },
          },
        }
      );

      const rzpClient = getRazorpayClient();
      const refundSpy = vi.spyOn(rzpClient.payments, 'refund');
      vi.spyOn(rzpClient.payments, 'fetchMultipleRefund').mockImplementation(async (pid) => {
        if (pid === 'pay_RS1') {
          return {
            items: [
              {
                id: 'rfnd_RS1',
                payment_id: 'pay_RS1',
                amount: oSingle.order.totalPaise,
                currency: 'INR',
                status: 'processed',
                receipt: 'k-rs1',
              },
            ],
          };
        }
        if (pid === 'pay_RS2') {
          return {
            items: [
              {
                id: 'rfnd_RS2_A',
                payment_id: 'pay_RS2',
                amount: oMulti.order.totalPaise,
                currency: 'INR',
                status: 'processed',
                notes: { refundIdempotencyKey: 'k-rs2' },
              },
              {
                id: 'rfnd_RS2_B',
                payment_id: 'pay_RS2',
                amount: oMulti.order.totalPaise,
                currency: 'INR',
                status: 'processed',
                notes: { refundIdempotencyKey: 'k-rs2' },
              },
            ],
          };
        }
        if (pid === 'pay_RS3') {
          throw new Error('Gateway error');
        }
        if (pid === 'pay_RS4') {
          return { malformed: true };
        }
        if (pid === 'pay_ORPH_RS5') {
          return {
            items: [
              {
                id: 'rfnd_ORPH_RS5',
                payment_id: 'pay_ORPH_RS5',
                amount: oOrphan.order.totalPaise,
                currency: 'INR',
                status: 'processed',
                notes: { refundIdempotencyKey: 'k-orph-rs5' },
              },
            ],
          };
        }
        return { items: [] };
      });

      const res = await reconcileRefunds({ batchSize: 10 });
      expect(res.scanned).toBe(5);
      expect(res.resolvedCount).toBe(2);
      expect(res.manualReviewCount).toBe(3);
      expect(refundSpy).not.toHaveBeenCalled();

      const p1 = await Payment.findOne({ orderId: oSingle.order.id }).lean();
      expect(p1.status).toBe('REFUNDED');
      expect(p1.refundStatus).toBe('PROCESSED');
      expect(p1.razorpayRefundId).toBe('rfnd_RS1');
      expect((await Order.findById(oSingle.order.id).lean()).paymentStatus).toBe('REFUNDED');

      for (const ambig of [oMulti, oErr, oIncomplete]) {
        const p = await Payment.findOne({ orderId: ambig.order.id }).lean();
        const o = await Order.findById(ambig.order.id).lean();
        expect(p.refundStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
        expect(p.refundLastCheckedAt).toBeTruthy();
        expect(o.needsManualReview).toBe(true);
      }

      const p5 = await Payment.findOne({ orderId: oOrphan.order.id }).lean();
      const o5 = await Order.findById(oOrphan.order.id).lean();
      expect(p5.status).toBe('CAPTURED');
      expect(p5.refundStatus).toBe('NONE');
      expect(o5.paymentStatus).toBe('PAID');
      expect(p5.orphanPaymentDetails[0].razorpayRefundId).toBe('rfnd_ORPH_RS5');
      expect(p5.orphanPaymentDetails[0].refundStatus).toBe('PROCESSED');
    });

    it('invokes reconcileRefunds through the default scheduler with configured bounded batchSize', async () => {
      const spy = vi
        .spyOn(reconcileJob, 'reconcileRefunds')
        .mockResolvedValueOnce({ scanned: 0, resolvedCount: 0, manualReviewCount: 0 });
      const scheduler = createReconciliationScheduler({ intervalMs: 60_000, batchSize: 11 });
      const summary = await scheduler.triggerRun();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith({ batchSize: 11 });
      expect(summary.reconcileRefunds).toEqual({
        scanned: 0,
        resolvedCount: 0,
        manualReviewCount: 0,
      });
    });
  });

  describe('Phase 3B.3.1 — Strict refund provider response & reconciliation payment_id validation', () => {
    it('treats incomplete or mismatched refund creation responses as UNKNOWN_PENDING_RECONCILIATION for accepted payments without attaching refund ID or retrying', async () => {
      const admin = await createUserAndToken('admin', 'strictref@test.com');
      const rzpClient = getRazorpayClient();

      const cases = [
        { name: 'id_only', response: { id: 'rfnd_ID_ONLY' } },
        {
          name: 'missing_payment_id',
          response: { id: 'rfnd_NO_PID', amount: 60000, currency: 'INR' },
        },
        {
          name: 'wrong_payment_id',
          response: {
            id: 'rfnd_BAD_PID',
            payment_id: 'pay_DIFFERENT',
            amount: 60000,
            currency: 'INR',
          },
        },
        {
          name: 'missing_amount',
          response: (pid) => ({ id: 'rfnd_NO_AMT', payment_id: pid, currency: 'INR' }),
        },
        {
          name: 'wrong_amount',
          response: (pid) => ({
            id: 'rfnd_BAD_AMT',
            payment_id: pid,
            amount: 59999,
            currency: 'INR',
          }),
        },
        {
          name: 'missing_currency',
          response: (pid) => ({ id: 'rfnd_NO_CUR', payment_id: pid, amount: 60000 }),
        },
        {
          name: 'wrong_currency',
          response: (pid) => ({
            id: 'rfnd_BAD_CUR',
            payment_id: pid,
            amount: 60000,
            currency: 'USD',
          }),
        },
      ];

      for (const c of cases) {
        const { order, rzpPaymentId } = await createCapturedRazorpayOrder({
          email: `${c.name}@test.com`,
          sku: `REF-STR-${c.name.toUpperCase()}`,
          pricePaise: 60000,
          quantity: 1,
          rzpOrderId: `order_STR_${c.name}`,
          rzpPaymentId: `pay_STR_${c.name}`,
        });

        const refundSpy = vi
          .spyOn(rzpClient.payments, 'refund')
          .mockResolvedValueOnce(
            typeof c.response === 'function' ? c.response(rzpPaymentId) : c.response
          );

        const res = await request(app)
          .post(`/api/v1/admin/orders/${order.id}/refund`)
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ reason: `Strict test ${c.name}` });

        expect(res.status).toBe(503);
        expect(res.body.error.code).toBe('REFUND_OUTCOME_AMBIGUOUS');
        expect(refundSpy).toHaveBeenCalledTimes(1);

        const payDoc = await Payment.findOne({ orderId: order.id }).lean();
        const ordDoc = await Order.findById(order.id).lean();
        expect(payDoc.refundStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
        expect(payDoc.razorpayRefundId).toBeUndefined();
        expect(payDoc.refundIdempotencyKey).toBeTruthy();
        expect(ordDoc.needsManualReview).toBe(true);

        refundSpy.mockRestore();
      }
    });

    it('applies the same strict refund creation validation to orphan payments', async () => {
      const admin = await createUserAndToken('admin', 'strictorph@test.com');
      const { order, rzpOrderId, rzpPaymentId } = await createCapturedRazorpayOrder({
        email: 'strictorph-c@test.com',
        sku: 'REF-STR-ORPH',
        pricePaise: 50000,
        quantity: 1,
        rzpOrderId: 'order_STR_O_ACC',
        rzpPaymentId: 'pay_STR_O_ACC',
      });

      await Payment.updateOne(
        { orderId: order.id },
        {
          $push: {
            orphanPaymentDetails: {
              razorpayOrderId: 'order_STR_O_BAD',
              razorpayPaymentId: 'pay_STR_O_BAD',
              amountPaise: order.totalPaise,
              currency: 'INR',
              method: 'upi',
              status: 'captured',
              refundStatus: 'PENDING_REVIEW',
              capturedAt: new Date(),
              recordedAt: new Date(),
            },
          },
        }
      );

      const rzpClient = getRazorpayClient();
      const refundSpy = vi
        .spyOn(rzpClient.payments, 'refund')
        .mockResolvedValueOnce({ id: 'rfnd_ORPH_ONLY_ID' });

      const res = await request(app)
        .post(`/api/v1/admin/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          reason: 'Orphan strict check',
          orphanOrderId: 'order_STR_O_BAD',
          orphanPaymentId: 'pay_STR_O_BAD',
        });

      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('REFUND_OUTCOME_AMBIGUOUS');
      expect(refundSpy).toHaveBeenCalledTimes(1);

      const payDoc = await Payment.findOne({ orderId: order.id }).lean();
      const ordDoc = await Order.findById(order.id).lean();
      expect(payDoc.razorpayOrderId).toBe(rzpOrderId);
      expect(payDoc.razorpayPaymentId).toBe(rzpPaymentId);
      expect(payDoc.refundStatus).toBe('NONE');
      expect(payDoc.orphanPaymentDetails[0].refundStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
      expect(payDoc.orphanPaymentDetails[0].razorpayRefundId).toBeUndefined();
      expect(payDoc.orphanPaymentDetails[0].refundIdempotencyKey).toBeTruthy();
      expect(ordDoc.needsManualReview).toBe(true);
    });

    it('rejects missing payment_id during reconcileRefunds for both unattached and already-attached refunds without retrying refund()', async () => {
      const unattached = await createCapturedRazorpayOrder({
        email: 'recnopid1@test.com',
        sku: 'REF-NOPID-1',
        rzpOrderId: 'order_NP1',
        rzpPaymentId: 'pay_NP1',
      });
      const attached = await createCapturedRazorpayOrder({
        email: 'recnopid2@test.com',
        sku: 'REF-NOPID-2',
        rzpOrderId: 'order_NP2',
        rzpPaymentId: 'pay_NP2',
      });

      await Payment.updateOne(
        { orderId: unattached.order.id },
        { $set: { refundStatus: 'UNKNOWN_PENDING_RECONCILIATION', refundIdempotencyKey: 'k-np1' } }
      );
      await Payment.updateOne(
        { orderId: attached.order.id },
        {
          $set: {
            refundStatus: 'PROCESSING',
            razorpayRefundId: 'rfnd_NP2',
            refundIdempotencyKey: 'k-np2',
          },
        }
      );

      const rzpClient = getRazorpayClient();
      const refundSpy = vi.spyOn(rzpClient.payments, 'refund');
      vi.spyOn(rzpClient.payments, 'fetchMultipleRefund').mockImplementation(async (pid) => {
        if (pid === 'pay_NP1') {
          return {
            items: [
              {
                id: 'rfnd_NP1_MISSING_PID',
                // payment_id intentionally omitted
                amount: unattached.order.totalPaise,
                currency: 'INR',
                status: 'processed',
                receipt: 'k-np1',
              },
            ],
          };
        }
        return {
          items: [
            {
              id: 'rfnd_NP2',
              // payment_id intentionally omitted
              amount: attached.order.totalPaise,
              currency: 'INR',
              status: 'processed',
            },
          ],
        };
      });

      const res = await reconcileRefunds({ batchSize: 10 });
      expect(res.scanned).toBe(2);
      expect(res.resolvedCount).toBe(0);
      expect(res.manualReviewCount).toBe(2);
      expect(refundSpy).not.toHaveBeenCalled();

      const p1 = await Payment.findOne({ orderId: unattached.order.id }).lean();
      const o1 = await Order.findById(unattached.order.id).lean();
      expect(p1.refundStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
      expect(p1.razorpayRefundId).toBeUndefined();
      expect(p1.refundLastCheckedAt).toBeTruthy();
      expect(o1.needsManualReview).toBe(true);

      const p2 = await Payment.findOne({ orderId: attached.order.id }).lean();
      const o2 = await Order.findById(attached.order.id).lean();
      expect(p2.refundStatus).toBe('PROCESSING');
      expect(p2.status).toBe('CAPTURED');
      expect(p2.refundLastCheckedAt).toBeTruthy();
      expect(o2.needsManualReview).toBe(true);
    });
  });
});
