import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { getEnv, loadEnv, resetEnvCache } from '../src/config/env.js';
import { getRazorpayClient } from '../src/config/razorpay.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { createOrder } from '../src/modules/orders/order.service.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { Notification } from '../src/modules/notifications/notification.model.js';
import {
  buildOrderTemplateData,
  enqueueNotification,
} from '../src/modules/notifications/notification.service.js';
import {
  claimNextNotification,
  computeRetryDelayMs,
  deliverClaimedNotification,
  failExhaustedNotifications,
  processNotificationBatch,
} from '../src/modules/notifications/notification.worker.js';
import {
  EmailDeliveryError,
  createResendProvider,
} from '../src/modules/notifications/providers/resend.provider.js';
import { renderEmailTemplate } from '../src/modules/notifications/templates/emailTemplates.js';
import { reconcileRefunds } from '../src/jobs/reconcilePayments.job.js';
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

async function createUserAndToken(role, email, name = `${role} user`) {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  const user = await User.create({
    name,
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

async function seedVariant(sku = 'NOTIF-1', pricePaise = 49900, stock = 10, productName = null) {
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
    name: productName || `Prod ${sku}`,
    slug: `prod-${sku.toLowerCase()}`,
    description: 'Notification test product',
    categoryId: cat._id,
    brandId: brand._id,
    hasVariants: false,
    isActive: true,
    isArchived: false,
  });
  return ProductVariant.create({
    productId: product._id,
    sku,
    label: 'Ruby <Red>',
    optionKey: '__default__',
    pricePaise,
    stockQuantity: stock,
    reservedQuantity: 0,
    isActive: true,
    isArchived: false,
  });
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

describe('Phase 3B.4 — Email Notifications & Reliable Delivery', () => {
  describe('Outbox atomicity, env validation & disabled mode', () => {
    it('fails fast when EMAIL_ENABLED=true without API key or valid sender email, and skips sending safely when disabled', async () => {
      expect(() =>
        loadEnv({
          ...process.env,
          EMAIL_ENABLED: 'true',
          EMAIL_API_KEY: '',
          EMAIL_FROM_ADDRESS: 'not-an-email',
        })
      ).toThrow(/EMAIL_API_KEY|EMAIL_FROM_ADDRESS/);

      const customer = await createUserAndToken('customer', 'disabled@test.com');
      const variant = await seedVariant('NOTIF-DIS', 45000, 5);

      const res = await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'PAY_AT_STORE',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        });
      expect(res.status).toBe(201);

      const queued = await Notification.find({ orderId: res.body.data.order.id }).lean();
      expect(queued).toHaveLength(1);
      expect(queued[0].eventType).toBe('ORDER_CONFIRMED_PAY_AT_STORE');
      expect(queued[0].status).toBe('PENDING');

      // Disabled worker does not send and leaves queue intact
      const batchRes = await processNotificationBatch({ batchSize: 10 });
      expect(batchRes.skipped).toBe('disabled');
      expect((await Notification.findById(queued[0]._id).lean()).status).toBe('PENDING');
    });

    it('rolls back notification records when enclosing business transaction fails and never duplicates on retries', async () => {
      const customer = await createUserAndToken('customer', 'rollback@test.com');
      const variant = await seedVariant('NOTIF-RB', 45000, 1);

      // Insufficient stock checkout aborts transaction -> 0 orders, 0 notifications
      const failRes = await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 5 }],
        });
      expect(failRes.status).toBe(409);
      expect(await Order.countDocuments({})).toBe(0);
      expect(await Notification.countDocuments({})).toBe(0);

      // Explicit transaction abort rolls back enqueueNotification
      const fakeOrderId = new mongoose.Types.ObjectId();
      const s = await mongoose.startSession();
      try {
        await expect(
          s.withTransaction(async () => {
            await enqueueNotification(
              {
                idempotencyKey: 'tx-abort-test-key',
                eventType: 'ORDER_CONFIRMED_ONLINE',
                recipientEmail: 'rollback@test.com',
                orderId: fakeOrderId,
                templateData: { orderNumber: 'ORD-ABORT' },
              },
              s
            );
            throw new Error('Force rollback');
          })
        ).rejects.toThrow('Force rollback');
      } finally {
        await s.endSession();
      }
      expect(await Notification.countDocuments({ idempotencyKey: 'tx-abort-test-key' })).toBe(0);

      // Duplicate enqueue inside a committed transaction never throws E11000 or duplicates
      const s2 = await mongoose.startSession();
      try {
        await s2.withTransaction(async () => {
          const r1 = await enqueueNotification(
            {
              idempotencyKey: 'dup-enqueue-key',
              eventType: 'ORDER_CONFIRMED_ONLINE',
              recipientEmail: 'rollback@test.com',
              orderId: fakeOrderId,
              templateData: { orderNumber: 'ORD-DUP' },
            },
            s2
          );
          const r2 = await enqueueNotification(
            {
              idempotencyKey: 'dup-enqueue-key',
              eventType: 'ORDER_CONFIRMED_ONLINE',
              recipientEmail: 'rollback@test.com',
              orderId: fakeOrderId,
              templateData: { orderNumber: 'ORD-DUP' },
            },
            s2
          );
          expect(r1.enqueued).toBe(true);
          expect(r2.duplicate).toBe(true);
        });
      } finally {
        await s2.endSession();
      }
      expect(await Notification.countDocuments({ idempotencyKey: 'dup-enqueue-key' })).toBe(1);
    });
  });

  describe('Lifecycle integration (all 10 events + idempotency + orphan isolation)', () => {
    it('enqueues all 10 lifecycle events atomically, avoids duplicates on replays, skips REFUND_FAILED on ambiguity, and isolates orphan refunds', async () => {
      const admin = await createUserAndToken('admin', 'notifadmin@test.com');
      const staff = await createUserAndToken('staff', 'notifstaff@test.com');
      const customer = await createUserAndToken('customer', 'notifcust@test.com');
      const variant = await seedVariant('NOTIF-LIFE', 50000, 10);
      const rzpClient = getRazorpayClient();

      // 1. Pay-at-store order -> ORDER_CONFIRMED_PAY_AT_STORE -> READY_FOR_PICKUP -> ORDER_COLLECTED
      const storeOrder = (
        await request(app)
          .post('/api/v1/orders')
          .set('Authorization', `Bearer ${customer.token}`)
          .send({
            paymentMethod: 'PAY_AT_STORE',
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          })
      ).body.data.order;

      expect(
        (
          await request(app)
            .patch(`/api/v1/admin/orders/${storeOrder.id}/status`)
            .set('Authorization', `Bearer ${staff.token}`)
            .send({ orderStatus: 'READY_FOR_PICKUP' })
        ).status
      ).toBe(200);

      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${storeOrder.id}/collect`)
            .set('Authorization', `Bearer ${staff.token}`)
            .send({ collectedMethod: 'UPI' })
        ).status
      ).toBe(200);

      const storeEvents = (
        await Notification.find({ orderId: storeOrder.id }).sort({ createdAt: 1 }).lean()
      ).map((n) => n.eventType);
      expect(storeEvents).toEqual([
        'ORDER_CONFIRMED_PAY_AT_STORE',
        'ORDER_READY_FOR_PICKUP',
        'ORDER_COLLECTED',
      ]);

      // 2. Online Razorpay order -> ORDER_CONFIRMED_ONLINE -> PAYMENT_FAILED -> PAYMENT_SUCCEEDED (idempotent with order.paid)
      const onlineOrder = (
        await request(app)
          .post('/api/v1/orders')
          .set('Authorization', `Bearer ${customer.token}`)
          .send({
            paymentMethod: 'RAZORPAY',
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          })
      ).body.data.order;

      vi.spyOn(rzpClient.orders, 'create').mockResolvedValueOnce({
        id: 'order_NL_1',
        amount: onlineOrder.totalPaise,
        currency: 'INR',
      });
      await request(app)
        .post('/api/v1/payments/razorpay/create-order')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ orderId: onlineOrder.id });

      // Failed attempt webhook
      await sendSignedWebhook({
        eventId: 'evt_nl_fail_1',
        payload: {
          entity: 'event',
          event: 'payment.failed',
          payload: {
            payment: {
              entity: {
                id: 'pay_NL_1',
                order_id: 'order_NL_1',
                amount: onlineOrder.totalPaise,
                currency: 'INR',
                error_description: 'Card declined',
              },
            },
          },
        },
      });
      // Duplicate failed webhook -> no duplicate notification
      await sendSignedWebhook({
        eventId: 'evt_nl_fail_2',
        payload: {
          entity: 'event',
          event: 'payment.failed',
          payload: {
            payment: {
              entity: {
                id: 'pay_NL_1',
                order_id: 'order_NL_1',
                amount: onlineOrder.totalPaise,
                currency: 'INR',
                error_description: 'Card declined',
              },
            },
          },
        },
      });

      // Authorized + Captured + duplicate order.paid
      await sendSignedWebhook({
        eventId: 'evt_nl_cap_1',
        payload: {
          entity: 'event',
          event: 'payment.captured',
          payload: {
            payment: {
              entity: {
                id: 'pay_NL_1',
                order_id: 'order_NL_1',
                amount: onlineOrder.totalPaise,
                currency: 'INR',
                method: 'card',
                status: 'captured',
                captured_at: Math.floor(Date.now() / 1000),
              },
            },
          },
        },
      });
      await sendSignedWebhook({
        eventId: 'evt_nl_order_paid',
        payload: {
          entity: 'event',
          event: 'order.paid',
          payload: {
            order: {
              entity: {
                id: 'order_NL_1',
                amount: onlineOrder.totalPaise,
                amount_paid: onlineOrder.totalPaise,
                currency: 'INR',
                status: 'paid',
              },
            },
            payment: {
              entity: {
                id: 'pay_NL_1',
                order_id: 'order_NL_1',
                amount: onlineOrder.totalPaise,
                currency: 'INR',
                method: 'card',
                status: 'captured',
                captured_at: Math.floor(Date.now() / 1000),
              },
            },
          },
        },
      });

      // 3. Cancel paid order -> ORDER_CANCELLED
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${onlineOrder.id}/cancel`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ reason: 'Customer requested cancellation' })
        ).status
      ).toBe(200);

      // 4. Refund definitive 4xx failure -> REFUND_INITIATED + REFUND_FAILED
      vi.spyOn(rzpClient.payments, 'refund').mockRejectedValueOnce({
        statusCode: 400,
        error: { description: 'Bank rejected refund' },
      });
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${onlineOrder.id}/refund`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ reason: 'Attempt 1' })
        ).status
      ).toBe(502);

      // 5. Retry hits ambiguous timeout -> REFUND_INITIATED created, NO REFUND_FAILED email!
      const timeoutErr = new Error('timeout');
      timeoutErr.code = 'ETIMEDOUT';
      vi.spyOn(rzpClient.payments, 'refund').mockRejectedValueOnce(timeoutErr);
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/orders/${onlineOrder.id}/refund`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ reason: 'Attempt 2' })
        ).status
      ).toBe(503);

      expect(
        await Notification.countDocuments({ orderId: onlineOrder.id, eventType: 'REFUND_FAILED' })
      ).toBe(1);

      // 6. Reconcile finds processed refund -> REFUND_COMPLETED; subsequent webhook replay does NOT duplicate
      const payNow = await Payment.findOne({ orderId: onlineOrder.id }).lean();
      vi.spyOn(rzpClient.payments, 'fetchMultipleRefund').mockResolvedValueOnce({
        items: [
          {
            id: 'rfnd_NL_OK',
            payment_id: 'pay_NL_1',
            amount: onlineOrder.totalPaise,
            currency: 'INR',
            status: 'processed',
            receipt: payNow.refundIdempotencyKey,
          },
        ],
      });
      await reconcileRefunds();
      await sendSignedWebhook({
        eventId: 'evt_nl_rfnd_dup',
        payload: {
          entity: 'event',
          event: 'refund.processed',
          payload: {
            refund: {
              entity: {
                id: 'rfnd_NL_OK',
                payment_id: 'pay_NL_1',
                amount: onlineOrder.totalPaise,
                currency: 'INR',
                status: 'processed',
              },
            },
          },
        },
      });

      expect(
        await Notification.countDocuments({ orderId: onlineOrder.id, eventType: 'PAYMENT_FAILED' })
      ).toBe(1);
      expect(
        await Notification.countDocuments({
          orderId: onlineOrder.id,
          eventType: 'PAYMENT_SUCCEEDED',
        })
      ).toBe(1);
      expect(
        await Notification.countDocuments({ orderId: onlineOrder.id, eventType: 'ORDER_CANCELLED' })
      ).toBe(1);
      expect(
        await Notification.countDocuments({
          orderId: onlineOrder.id,
          eventType: 'REFUND_INITIATED',
        })
      ).toBe(2);
      expect(
        await Notification.countDocuments({
          orderId: onlineOrder.id,
          eventType: 'REFUND_COMPLETED',
        })
      ).toBe(1);

      // 7. Orphan refund notification carries isOrphanRefund: true & refundTarget: 'ORPHAN'
      await Payment.updateOne(
        { orderId: onlineOrder.id },
        {
          $push: {
            orphanPaymentDetails: {
              razorpayOrderId: 'order_NL_ORPH',
              razorpayPaymentId: 'pay_NL_ORPH',
              amountPaise: onlineOrder.totalPaise,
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
      vi.spyOn(rzpClient.payments, 'refund').mockResolvedValueOnce({
        id: 'rfnd_NL_ORPH',
        payment_id: 'pay_NL_ORPH',
        amount: onlineOrder.totalPaise,
        currency: 'INR',
        status: 'pending',
      });
      await request(app)
        .post(`/api/v1/admin/orders/${onlineOrder.id}/refund`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          reason: 'Refund duplicate payment',
          orphanOrderId: 'order_NL_ORPH',
          orphanPaymentId: 'pay_NL_ORPH',
        });

      const orphanNotif = await Notification.findOne({
        orderId: onlineOrder.id,
        isOrphanRefund: true,
        eventType: 'REFUND_INITIATED',
      }).lean();
      expect(orphanNotif).toBeTruthy();
      expect(orphanNotif.templateData.refundTarget).toBe('ORPHAN');

      // 8. Admin read-only status endpoint RBAC & sanitized fields
      const deniedStaff = await request(app)
        .get('/api/v1/admin/notifications')
        .set('Authorization', `Bearer ${staff.token}`);
      expect(deniedStaff.status).toBe(403);
      const deniedCust = await request(app)
        .get('/api/v1/admin/notifications')
        .set('Authorization', `Bearer ${customer.token}`);
      expect(deniedCust.status).toBe(403);
      const adminList = await request(app)
        .get(`/api/v1/admin/notifications?orderId=${onlineOrder.id}`)
        .set('Authorization', `Bearer ${admin.token}`);
      expect(adminList.status).toBe(200);
      expect(adminList.body.data.length).toBeGreaterThanOrEqual(6);
      expect(adminList.body.data[0].recipientEmailMasked).toBe('no***@test.com');
      expect(adminList.body.data[0].recipientEmail).toBeUndefined();
      expect(adminList.body.data[0].templateData).toBeUndefined();
    });
  });

  describe('Worker leasing, concurrency, retries & ambiguity handling', () => {
    it('prevents concurrent duplicate claims, fences stale lease holders, and reclaims expired leases', async () => {
      const orderId = new mongoose.Types.ObjectId();
      const created = await Notification.create({
        idempotencyKey: 'lease-test-1',
        eventType: 'ORDER_CONFIRMED_ONLINE',
        recipientEmail: 'worker@test.com',
        orderId,
        templateData: { orderNumber: 'ORD-LEASE-1', totalPaise: 50000, subtotalPaise: 50000 },
        status: 'PENDING',
        maxAttempts: 3,
        nextRetryAt: new Date(Date.now() - 1000),
      });

      // Concurrent claims -> exactly 1 wins
      const [c1, c2] = await Promise.all([claimNextNotification(), claimNextNotification()]);
      const winners = [c1, c2].filter(Boolean);
      expect(winners).toHaveLength(1);
      const workerA = winners[0];

      // Expire lease & Worker B reclaims
      await Notification.updateOne(
        { _id: created._id },
        { $set: { leaseExpiresAt: new Date(Date.now() - 5000) } }
      );
      const workerB = await claimNextNotification();
      expect(workerB).not.toBeNull();
      expect(workerB.leaseToken).not.toBe(workerA.leaseToken);
      expect(workerB.doc.attemptCount).toBe(2);

      // Worker B sends successfully
      const mockProvider = {
        name: 'mock',
        send: vi.fn().mockResolvedValue({ providerMessageId: 'msg_B' }),
      };
      const bRes = await deliverClaimedNotification(workerB.doc, workerB.leaseToken, {
        provider: mockProvider,
      });
      expect(bRes.outcome).toBe('SENT');

      // Stale Worker A tries to finish with failure -> fenced out!
      const failingProvider = {
        name: 'mock',
        send: vi.fn().mockRejectedValue(
          new EmailDeliveryError('PROVIDER_HTTP_500', 'stale error', {
            retryable: true,
            ambiguous: true,
          })
        ),
      };
      const aRes = await deliverClaimedNotification(workerA.doc, workerA.leaseToken, {
        provider: failingProvider,
      });
      expect(aRes.outcome).toBe('LEASE_LOST');

      const finalDoc = await Notification.findById(created._id).lean();
      expect(finalDoc.status).toBe('SENT');
      expect(finalDoc.providerMessageId).toBe('msg_B');
    });

    it('handles SENT, 429 rate-limit retry, ambiguous timeout retry, permanent failure, and maxAttempts exhaustion', async () => {
      const orderId = new mongoose.Types.ObjectId();
      const mk = (key, maxAttempts = 3) =>
        Notification.create({
          idempotencyKey: key,
          eventType: 'ORDER_READY_FOR_PICKUP',
          recipientEmail: 'retry@test.com',
          orderId,
          templateData: { orderNumber: 'ORD-RETRY', totalPaise: 10000, subtotalPaise: 10000 },
          status: 'PENDING',
          maxAttempts,
          nextRetryAt: new Date(Date.now() - 1000),
        });

      const nRate = await mk('k-rate');
      const nTimeout = await mk('k-timeout');
      const nPerm = await mk('k-perm');
      const nExhaust = await mk('k-exhaust', 1);

      // Direct Resend adapter test (mocked fetch; zero network calls)
      const prevKey = process.env.EMAIL_API_KEY;
      const prevFrom = process.env.EMAIL_FROM_ADDRESS;
      process.env.EMAIL_API_KEY = 're_test_mock_key_12345';
      process.env.EMAIL_FROM_ADDRESS = 'orders@store.example';
      resetEnvCache();
      try {
        const okResend = createResendProvider({
          fetchImpl: async () => ({
            ok: true,
            status: 200,
            json: async () => ({ id: 're_msg_123' }),
          }),
        });
        expect(
          await okResend.send({
            to: 'retry@test.com',
            subject: 'Subj',
            html: '<p>Hi</p>',
            text: 'Hi',
            idempotencyKey: 'k-ok-resend',
          })
        ).toEqual({ providerMessageId: 're_msg_123' });

        const rateProvider = createResendProvider({
          fetchImpl: async () => ({
            ok: false,
            status: 429,
            headers: { get: (h) => (h === 'retry-after' ? '120' : null) },
            json: async () => ({ message: 'Too many requests' }),
          }),
        });
        const claimedRate = await claimNextNotification(new Date(), { notificationId: nRate._id });
        const rateRes = await deliverClaimedNotification(claimedRate.doc, claimedRate.leaseToken, {
          provider: rateProvider,
          random: () => 0.5,
        });
        expect(rateRes.outcome).toBe('RETRY_PENDING');
        const rateDoc = await Notification.findById(nRate._id).lean();
        expect(rateDoc.lastErrorCode).toBe('RATE_LIMITED');
        expect(rateDoc.lastOutcomeAmbiguous).toBe(false);
        expect(rateDoc.nextRetryAt.getTime()).toBeGreaterThan(Date.now() + 100_000);

        const authFailAdapter = createResendProvider({
          fetchImpl: async () => ({
            ok: false,
            status: 401,
            json: async () => ({ message: 'Invalid API key' }),
          }),
        });
        await expect(
          authFailAdapter.send({
            to: 'retry@test.com',
            subject: 'Subj',
            html: '<p>Hi</p>',
            text: 'Hi',
            idempotencyKey: 'k-auth-fail',
          })
        ).rejects.toMatchObject({ code: 'PROVIDER_AUTH_ERROR', retryable: false });

        const abortAdapter = createResendProvider({
          fetchImpl: async () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            throw e;
          },
        });
        await expect(
          abortAdapter.send({
            to: 'retry@test.com',
            subject: 'Subj',
            html: '<p>Hi</p>',
            text: 'Hi',
            idempotencyKey: 'k-abort',
          })
        ).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT', retryable: true, ambiguous: true });
      } finally {
        if (prevKey === undefined) delete process.env.EMAIL_API_KEY;
        else process.env.EMAIL_API_KEY = prevKey;
        if (prevFrom === undefined) delete process.env.EMAIL_FROM_ADDRESS;
        else process.env.EMAIL_FROM_ADDRESS = prevFrom;
        resetEnvCache();
      }

      // Ambiguous timeout -> RETRY_PENDING + lastOutcomeAmbiguous: true
      const cTimeout = await claimNextNotification(new Date(), { notificationId: nTimeout._id });
      const tRes = await deliverClaimedNotification(cTimeout.doc, cTimeout.leaseToken, {
        provider: {
          name: 'resend',
          send: async () => {
            throw new EmailDeliveryError('PROVIDER_TIMEOUT', 'Request timed out', {
              retryable: true,
              ambiguous: true,
            });
          },
        },
      });
      expect(tRes.outcome).toBe('RETRY_PENDING');
      expect((await Notification.findById(nTimeout._id).lean()).lastOutcomeAmbiguous).toBe(true);

      // Permanent error -> FAILED immediately
      const cPerm = await claimNextNotification(new Date(), { notificationId: nPerm._id });
      const pRes = await deliverClaimedNotification(cPerm.doc, cPerm.leaseToken, {
        provider: {
          name: 'resend',
          send: async () => {
            throw new EmailDeliveryError('INVALID_REQUEST_OR_RECIPIENT', 'Invalid email', {
              retryable: false,
              ambiguous: false,
            });
          },
        },
      });
      expect(pRes.outcome).toBe('FAILED');
      expect((await Notification.findById(nPerm._id).lean()).status).toBe('FAILED');

      // Exhausted maxAttempts (1) -> FAILED even on retryable error
      const cEx = await claimNextNotification(new Date(), { notificationId: nExhaust._id });
      const exRes = await deliverClaimedNotification(cEx.doc, cEx.leaseToken, {
        provider: {
          name: 'resend',
          send: async () => {
            throw new EmailDeliveryError('PROVIDER_HTTP_503', 'Service unavailable', {
              retryable: true,
              ambiguous: true,
            });
          },
        },
      });
      expect(exRes.outcome).toBe('FAILED');
      expect((await Notification.findById(nExhaust._id).lean()).status).toBe('FAILED');

      // Backoff grows with attempt count and honors retryAfterMs
      expect(computeRetryDelayMs(2, { random: () => 0 })).toBe(60_000);
      expect(computeRetryDelayMs(1, { retryAfterMs: 90_000, random: () => 0 })).toBe(90_000);
    });

    it('scheduler awaits in-flight notification work on stop() and skips overlapping runs', async () => {
      let release;
      const started = new Promise((resolve) => {
        release = resolve;
      });
      let unblock;
      const gate = new Promise((resolve) => {
        unblock = resolve;
      });

      const scheduler = createReconciliationScheduler({
        intervalMs: 60_000,
        tasks: [
          {
            name: 'processNotificationBatch',
            run: async () => {
              release();
              await gate;
              return { sentCount: 1 };
            },
          },
        ],
      });

      const p = scheduler.triggerRun();
      await started;
      expect(await scheduler.triggerRun()).toEqual({ skipped: 'overlap' });

      let stopDone = false;
      const stopPromise = scheduler.stop().then(() => {
        stopDone = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(stopDone).toBe(false);

      unblock();
      await stopPromise;
      await p;
      expect(stopDone).toBe(true);
    });
  });

  describe('Templates, HTML escaping & guest privacy', () => {
    it('escapes HTML injection, generates plain text, includes pickup-only notice, and omits guest tokens/secrets', async () => {
      const variant = await seedVariant(
        'NOTIF-XSS',
        79900,
        5,
        'Matte Lipstick <script>alert(1)</script>'
      );

      // Historical guest order seeded via service layer
      const guestResult = await createOrder(
        {
          paymentMethod: 'PAY_AT_STORE',
          guest: {
            name: '<img src=x onerror=alert(2)> Guest',
            email: 'guest-xss@test.com',
            phone: '9999999999',
          },
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        },
        null,
        null
      );
      const guestToken = guestResult.guestAccessToken;
      expect(guestToken).toBeTruthy();

      const notif = await Notification.findOne({ orderId: guestResult.order.id }).lean();
      expect(JSON.stringify(notif.templateData)).not.toContain(guestToken);
      expect(notif.templateData.guestAccessToken).toBeUndefined();
      expect(notif.templateData.guestAccessTokenHash).toBeUndefined();

      const rendered = renderEmailTemplate(notif.eventType, notif.templateData, {
        name: 'Rup Cosmetics',
        pickupAddress: '42 Park Road',
        contactEmail: 'care@rup.example',
      });

      expect(rendered.html).not.toContain('<script>');
      expect(rendered.html).not.toContain('<img src=x');
      expect(rendered.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(rendered.html).toContain('&lt;img src=x onerror=alert(2)&gt;');
      expect(rendered.html).toContain('In-Store Pickup Only');
      expect(rendered.html).toContain('₹799.00');
      expect(rendered.html).not.toContain(guestToken);
      expect(rendered.text).toContain('In-Store Pickup Only');
      expect(rendered.text).toContain('₹799.00');
      expect(rendered.text).not.toContain(guestToken);

      // Ensure buildOrderTemplateData drops sensitive fields even if present on input object
      const sanitized = buildOrderTemplateData({
        orderNumber: 'ORD-1',
        customerSnapshot: { name: 'Ana' },
        guestAccessTokenHash: 'secret-hash',
        razorpaySignature: 'sig-secret',
        items: [],
      });
      expect(sanitized.guestAccessTokenHash).toBeUndefined();
      expect(sanitized.razorpaySignature).toBeUndefined();
    });
  });

  describe('Phase 3B.4.1 — Maximum-attempt claim guard & exhausted recovery', () => {
    it('prevents reclaiming expired PROCESSING records at maxAttempts (1 and 3) and marks them FAILED without resending', async () => {
      const orderId = new mongoose.Types.ObjectId();
      const t0 = new Date('2026-12-30T10:00:00.000Z');
      const tExpired = new Date('2026-12-30T10:02:00.000Z');

      // 1. maxAttempts=1 claimed, worker crashes before outcome, lease expires
      const n1 = await Notification.create({
        idempotencyKey: 'exh-max1',
        eventType: 'ORDER_CONFIRMED_ONLINE',
        recipientEmail: 'exh1@test.com',
        orderId,
        templateData: { orderNumber: 'ORD-EXH-1', totalPaise: 10000, subtotalPaise: 10000 },
        status: 'PENDING',
        attemptCount: 0,
        maxAttempts: 1,
        nextRetryAt: t0,
        lastOutcomeAmbiguous: true,
      });

      const claimed1 = await claimNextNotification(t0, { notificationId: n1._id });
      expect(claimed1).not.toBeNull();
      expect(claimed1.doc.attemptCount).toBe(1);

      // Reclaim attempt after lease expiry must fail
      expect(await claimNextNotification(tExpired, { notificationId: n1._id })).toBeNull();

      // 2. maxAttempts=3 reaches attempt 3, crashes, lease expires
      const n3 = await Notification.create({
        idempotencyKey: 'exh-max3',
        eventType: 'ORDER_READY_FOR_PICKUP',
        recipientEmail: 'exh3@test.com',
        orderId,
        templateData: { orderNumber: 'ORD-EXH-3', totalPaise: 20000, subtotalPaise: 20000 },
        status: 'RETRY_PENDING',
        attemptCount: 2,
        maxAttempts: 3,
        nextRetryAt: t0,
        lastOutcomeAmbiguous: false,
      });
      const claimed3 = await claimNextNotification(t0, { notificationId: n3._id });
      expect(claimed3).not.toBeNull();
      expect(claimed3.doc.attemptCount).toBe(3);

      // Run batch after expiry -> recovers both as FAILED and sends 0 emails
      const mockProvider = { name: 'mock', send: vi.fn() };
      const batchRes = await processNotificationBatch({
        batchSize: 10,
        now: tExpired,
        provider: mockProvider,
      });
      expect(batchRes.exhaustedCount).toBe(2);
      expect(batchRes.scanned).toBe(0);
      expect(mockProvider.send).not.toHaveBeenCalled();

      const fresh1 = await Notification.findById(n1._id).lean();
      expect(fresh1.status).toBe('FAILED');
      expect(fresh1.leaseToken).toBeNull();
      expect(fresh1.lockedAt).toBeNull();
      expect(fresh1.leaseExpiresAt).toBeNull();
      expect(fresh1.nextRetryAt).toBeNull();
      expect(fresh1.lastErrorCode).toBe('MAX_ATTEMPTS_EXHAUSTED');
      expect(fresh1.lastOutcomeAmbiguous).toBe(true); // preserved!

      const fresh3 = await Notification.findById(n3._id).lean();
      expect(fresh3.status).toBe('FAILED');
      expect(fresh3.leaseToken).toBeNull();
      expect(fresh3.lastErrorCode).toBe('MAX_ATTEMPTS_EXHAUSTED');
      expect(fresh3.lastOutcomeAmbiguous).toBe(false);
    });

    it('leaves active unexpired PROCESSING leases untouched, fails exhausted PENDING/RETRY_PENDING, keeps normal retries working, and resists concurrent claim/recovery races', async () => {
      const orderId = new mongoose.Types.ObjectId();
      const tNow = new Date('2026-12-30T11:00:00.000Z');
      const tFuture = new Date('2026-12-30T11:05:00.000Z');
      const tPast = new Date('2026-12-30T10:55:00.000Z');

      // Active unexpired PROCESSING at attempt limit -> must NOT be modified
      const active = await Notification.create({
        idempotencyKey: 'exh-active',
        eventType: 'ORDER_CONFIRMED_ONLINE',
        recipientEmail: 'active@test.com',
        orderId,
        templateData: { orderNumber: 'ORD-ACT', totalPaise: 10000, subtotalPaise: 10000 },
        status: 'PROCESSING',
        attemptCount: 3,
        maxAttempts: 3,
        leaseToken: 'active-lease-tok',
        lockedAt: tNow,
        leaseExpiresAt: tFuture,
      });

      // PENDING and RETRY_PENDING already at maxAttempts -> FAILED without sending
      const exhPending = await Notification.create({
        idempotencyKey: 'exh-pending',
        eventType: 'ORDER_CANCELLED',
        recipientEmail: 'ep@test.com',
        orderId,
        templateData: { orderNumber: 'ORD-EP', totalPaise: 10000, subtotalPaise: 10000 },
        status: 'PENDING',
        attemptCount: 2,
        maxAttempts: 2,
        nextRetryAt: tPast,
      });
      const exhRetry = await Notification.create({
        idempotencyKey: 'exh-retry',
        eventType: 'PAYMENT_FAILED',
        recipientEmail: 'er@test.com',
        orderId,
        templateData: { orderNumber: 'ORD-ER', totalPaise: 10000, subtotalPaise: 10000 },
        status: 'RETRY_PENDING',
        attemptCount: 3,
        maxAttempts: 3,
        nextRetryAt: tPast,
        lastOutcomeAmbiguous: true,
      });

      // Ordinary retryable record below maxAttempts -> still claimed and sent!
      const healthyRetry = await Notification.create({
        idempotencyKey: 'healthy-retry',
        eventType: 'ORDER_COLLECTED',
        recipientEmail: 'ok@test.com',
        orderId,
        templateData: { orderNumber: 'ORD-OK', totalPaise: 10000, subtotalPaise: 10000 },
        status: 'RETRY_PENDING',
        attemptCount: 1,
        maxAttempts: 3,
        nextRetryAt: tPast,
      });

      // Concurrent recovery + claim on exhausted records cannot claim or send any exhausted item
      const [recRes, claimRes] = await Promise.all([
        failExhaustedNotifications({ batchSize: 10, now: tNow }),
        claimNextNotification(tNow, { notificationId: exhRetry._id }),
      ]);
      expect(recRes.failedExhaustedCount).toBe(2);
      expect(claimRes).toBeNull();

      // Active unexpired lease untouched
      const freshActive = await Notification.findById(active._id).lean();
      expect(freshActive.status).toBe('PROCESSING');
      expect(freshActive.leaseToken).toBe('active-lease-tok');

      // Exhausted PENDING and RETRY_PENDING marked FAILED with ambiguous flag preserved
      expect((await Notification.findById(exhPending._id).lean()).status).toBe('FAILED');
      const freshExhRetry = await Notification.findById(exhRetry._id).lean();
      expect(freshExhRetry.status).toBe('FAILED');
      expect(freshExhRetry.lastErrorCode).toBe('MAX_ATTEMPTS_EXHAUSTED');
      expect(freshExhRetry.lastOutcomeAmbiguous).toBe(true);

      // Healthy retry below limit still sends cleanly
      const mockProvider = {
        name: 'mock',
        send: vi.fn().mockResolvedValue({ providerMessageId: 'msg_ok_retry' }),
      };
      const batch = await processNotificationBatch({
        batchSize: 10,
        now: tNow,
        provider: mockProvider,
      });
      expect(batch.scanned).toBe(1);
      expect(batch.sentCount).toBe(1);
      expect(mockProvider.send).toHaveBeenCalledTimes(1);
      const freshHealthy = await Notification.findById(healthyRetry._id).lean();
      expect(freshHealthy.status).toBe('SENT');
      expect(freshHealthy.attemptCount).toBe(2);
    });
  });
});
