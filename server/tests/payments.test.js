import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { getEnv, MAX_RAZORPAY_TIMEOUT_MS, resetEnvCache } from '../src/config/env.js';
import {
  getRazorpayClient,
  RazorpayTimeoutError,
  resetRazorpayClient,
  runWithRazorpayTimeout,
} from '../src/config/razorpay.js';
import {
  INITIATION_LEASE_MS,
  isDefiniteProviderRejection,
} from '../src/modules/payments/payment.service.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { InventoryTransaction } from '../src/modules/inventory/inventoryTransaction.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { expireOverdueReservations } from '../src/jobs/expireReservations.job.js';
import {
  reconcileAmbiguousInitiations,
  reconcileOrphanProviderOrders,
} from '../src/jobs/reconcilePayments.job.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

function signCheckout(razorpayOrderId, razorpayPaymentId) {
  return crypto
    .createHmac('sha256', getEnv().RAZORPAY_KEY_SECRET)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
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

async function seedVariant(sku = 'PAY-SKU-1', pricePaise = 49900, stock = 10) {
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
    description: 'Payment test product',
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

describe('Phase 3B.1 — Razorpay Order Creation & Payment Verification', () => {
  it('creates Razorpay order with exact server amount/INR, reuses it on duplicate calls, and rejects client amount/non-owners', async () => {
    const customer = await createUserAndToken('customer', 'pay1@test.com');
    const otherCustomer = await createUserAndToken('customer', 'pay2@test.com');
    const variant = await seedVariant('PAY-1', 59900, 10);

    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        paymentMethod: 'RAZORPAY',
        items: [{ variantId: variant._id.toString(), quantity: 2 }],
      });
    const order = orderRes.body.data.order;

    // Client cannot pass amount/currency
    const forged = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id, amountPaise: 100 });
    expect(forged.status).toBe(422);

    // Non-owner cannot initiate payment
    const nonOwner = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${otherCustomer.token}`)
      .send({ orderId: order.id });
    expect(nonOwner.status).toBe(404);

    // Mock Razorpay orders.create
    const rzpClient = getRazorpayClient();
    const createSpy = vi
      .spyOn(rzpClient.orders, 'create')
      .mockResolvedValue({ id: 'order_RZP123456', amount: order.totalPaise, currency: 'INR' });

    const created = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(created.status).toBe(200);
    expect(created.body.data.razorpayOrderId).toBe('order_RZP123456');
    expect(created.body.data.amountPaise).toBe(119800);
    expect(created.body.data.currency).toBe('INR');
    expect(created.body.data.keyId).toBe(getEnv().RAZORPAY_KEY_ID);
    expect(created.body.data.reused).toBe(false);
    expect(created.body.data.keySecret).toBeUndefined();

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 119800,
        currency: 'INR',
        receipt: order.orderNumber,
      })
    );

    // Duplicate call reuses existing Razorpay order without calling provider again
    const reused = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(reused.status).toBe(200);
    expect(reused.body.data.razorpayOrderId).toBe('order_RZP123456');
    expect(reused.body.data.reused).toBe(true);
    expect(createSpy).toHaveBeenCalledTimes(1);

    // PAY_AT_STORE order cannot call Razorpay create-order
    const storeOrder = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'PAY_AT_STORE',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    const wrongMethod = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: storeOrder.id });
    expect(wrongMethod.status).toBe(400);
    expect(wrongMethod.body.error.code).toBe('INVALID_PAYMENT_METHOD');
  });

  it('leaves local order and payment state consistent when Razorpay provider fails or times out', async () => {
    const customer = await createUserAndToken('customer', 'payfail@test.com');
    const variant = await seedVariant('PAY-FAIL', 40000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockRejectedValueOnce({
      statusCode: 400,
      error: { description: 'Bad request from provider' },
    });

    const res = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PAYMENT_GATEWAY_ERROR');

    const dbOrder = await Order.findById(order.id).lean();
    const dbPayment = await Payment.findOne({ orderId: order.id }).lean();
    const dbVariant = await ProductVariant.findById(variant._id).lean();
    const releaseEntries = await InventoryTransaction.find({
      orderId: order.id,
      type: 'RELEASE',
    }).lean();

    expect(dbOrder.orderStatus).toBe('CANCELLED');
    expect(dbOrder.paymentStatus).toBe('VOID');
    expect(dbOrder.reservationStatus).toBe('RELEASED');
    expect(dbOrder.cancelledBy).toBe('SYSTEM');
    expect(dbOrder.cancelledReason).toBe('PAYMENT_GATEWAY_INIT_FAILED');
    expect(dbPayment.status).toBe('FAILED');
    expect(dbPayment.initiationStatus).toBe('FAILED');
    expect(dbPayment.razorpayOrderId).toBeUndefined();
    expect(dbVariant.reservedQuantity).toBe(0);
    expect(releaseEntries).toHaveLength(1);
  });

  it('verifies checkout signature idempotently without bypassing webhook authority or committing stock', async () => {
    const customer = await createUserAndToken('customer', 'payver@test.com');
    const other = await createUserAndToken('customer', 'payver2@test.com');
    const variant = await seedVariant('PAY-VER', 50000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 2 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockResolvedValue({
      id: 'order_VER123',
      amount: order.totalPaise,
      currency: 'INR',
    });

    await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });

    const validSig = signCheckout('order_VER123', 'pay_VER999');

    // Non-owner cannot verify
    expect(
      (
        await request(app)
          .post('/api/v1/payments/razorpay/verify')
          .set('Authorization', `Bearer ${other.token}`)
          .send({
            orderId: order.id,
            razorpayOrderId: 'order_VER123',
            razorpayPaymentId: 'pay_VER999',
            razorpaySignature: validSig,
          })
      ).status
    ).toBe(404);

    // Mismatched razorpayOrderId rejected
    expect(
      (
        await request(app)
          .post('/api/v1/payments/razorpay/verify')
          .set('Authorization', `Bearer ${customer.token}`)
          .send({
            orderId: order.id,
            razorpayOrderId: 'order_WRONG',
            razorpayPaymentId: 'pay_VER999',
            razorpaySignature: signCheckout('order_WRONG', 'pay_VER999'),
          })
      ).body.error.code
    ).toBe('RAZORPAY_ORDER_MISMATCH');

    // Invalid signature rejected
    expect(
      (
        await request(app)
          .post('/api/v1/payments/razorpay/verify')
          .set('Authorization', `Bearer ${customer.token}`)
          .send({
            orderId: order.id,
            razorpayOrderId: 'order_VER123',
            razorpayPaymentId: 'pay_VER999',
            razorpaySignature: '0'.repeat(64),
          })
      ).body.error.code
    ).toBe('INVALID_PAYMENT_SIGNATURE');

    // Valid signature succeeds, records paymentId, and stays awaitingWebhook (NO premature PAID or COMMIT_SALE)
    const ok1 = await request(app)
      .post('/api/v1/payments/razorpay/verify')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        orderId: order.id,
        razorpayOrderId: 'order_VER123',
        razorpayPaymentId: 'pay_VER999',
        razorpaySignature: validSig,
      });
    expect(ok1.status).toBe(200);
    expect(ok1.body.data.verified).toBe(true);
    expect(ok1.body.data.awaitingWebhook).toBe(true);
    expect(ok1.body.data.orderStatus).toBe('PENDING_PAYMENT');
    expect(ok1.body.data.paymentStatus).toBe('PENDING');
    expect(ok1.body.data.reservationStatus).toBe('RESERVED');

    // Duplicate verification is idempotent
    const ok2 = await request(app)
      .post('/api/v1/payments/razorpay/verify')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        orderId: order.id,
        razorpayOrderId: 'order_VER123',
        razorpayPaymentId: 'pay_VER999',
        razorpaySignature: validSig,
      });
    expect(ok2.status).toBe(200);
    expect(ok2.body.data.verified).toBe(true);

    // Inventory must NOT be committed by browser verification
    const dbVar = await ProductVariant.findById(variant._id).lean();
    expect(dbVar.stockQuantity).toBe(5);
    expect(dbVar.reservedQuantity).toBe(2);
    expect(await InventoryTransaction.countDocuments({ orderId: order.id, type: 'COMMIT_SALE' })).toBe(
      0
    );
  });

  it('rejects unauthenticated Razorpay endpoints and flags expired reservation on late browser verify', async () => {
    const customer = await createUserAndToken('customer', 'latepay@test.com');
    const variant = await seedVariant('PAY-LATE', 35000, 5);

    // Unauthenticated callers must sign in before creating orders or initiating/verifying payments
    expect(
      (
        await request(app)
          .post('/api/v1/payments/razorpay/create-order')
          .send({ orderNumber: 'ORD-000001' })
      ).status
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/v1/payments/razorpay/verify')
          .send({
            orderNumber: 'ORD-000001',
            razorpayOrderId: 'order_GUEST123',
            razorpayPaymentId: 'pay_LATE999',
            razorpaySignature: signCheckout('order_GUEST123', 'pay_LATE999'),
          })
      ).status
    ).toBe(401);

    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        paymentMethod: 'RAZORPAY',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(orderRes.status).toBe(201);
    const { order } = orderRes.body.data;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockResolvedValue({
      id: 'order_LATE123',
      amount: order.totalPaise,
      currency: 'INR',
    });

    // Authenticated customer initiation succeeds
    const cCreate = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderNumber: order.orderNumber });
    expect(cCreate.status).toBe(200);
    expect(cCreate.body.data.razorpayOrderId).toBe('order_LATE123');

    // Simulate expired reservation before browser verify arrives
    await Order.updateOne(
      { _id: order.id },
      { $set: { orderStatus: 'EXPIRED', reservationStatus: 'EXPIRED', paymentStatus: 'VOID' } }
    );

    const lateVerify = await request(app)
      .post('/api/v1/payments/razorpay/verify')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        orderNumber: order.orderNumber,
        razorpayOrderId: 'order_LATE123',
        razorpayPaymentId: 'pay_LATE999',
        razorpaySignature: signCheckout('order_LATE123', 'pay_LATE999'),
      });
    expect(lateVerify.status).toBe(200);
    expect(lateVerify.body.data.needsManualReview).toBe(true);
    expect(lateVerify.body.data.awaitingWebhook).toBe(true);
    expect(lateVerify.body.data.orderStatus).toBe('EXPIRED');
  });

  it('prevents concurrent duplicate Razorpay order creation so only one provider call executes', async () => {
    const customer = await createUserAndToken('customer', 'conc1@test.com');
    const variant = await seedVariant('PAY-CONC1', 45000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    const createSpy = vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 80));
      return { id: 'order_SINGLE_CONC', amount: order.totalPaise, currency: 'INR' };
    });

    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/v1/payments/razorpay/create-order')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ orderId: order.id }),
      request(app)
        .post('/api/v1/payments/razorpay/create-order')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ orderId: order.id }),
    ]);

    expect(createSpy).toHaveBeenCalledTimes(1);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const conflict = r1.status === 409 ? r1 : r2;
    expect(conflict.body.error.code).toBe('PAYMENT_INITIATION_IN_PROGRESS');

    const dbPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(dbPay.razorpayOrderId).toBe('order_SINGLE_CONC');
    expect(dbPay.initiationStatus).toBe('CREATED');
    expect(dbPay.initiationLeaseToken).toBeNull();
  });

  it('fences out a stale worker after an actual two-worker expired-lease reclaim and preserves the orphan ID', async () => {
    const customer = await createUserAndToken('customer', 'lease@test.com');
    const variant = await seedVariant('PAY-LEASE', 30000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    // Deferred gate so Worker A stays parked inside orders.create while Worker B runs end-to-end
    let workerAEntered;
    const workerAEnteredPromise = new Promise((resolve) => {
      workerAEntered = resolve;
    });
    let releaseWorkerA;
    const workerAGate = new Promise((resolve) => {
      releaseWorkerA = resolve;
    });

    const rzpClient = getRazorpayClient();
    let callCount = 0;
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        // Worker A parks mid-provider call
        workerAEntered();
        await workerAGate;
        return { id: 'order_WORKER_A_STALE', amount: order.totalPaise, currency: 'INR' };
      }
      // Worker B completes normally
      return { id: 'order_WORKER_B_WINNER', amount: order.totalPaise, currency: 'INR' };
    });

    // 1. Start Worker A (claims lease, parks in mocked Razorpay call).
    // Note: invoke .then() immediately because Supertest requests are lazy until awaited/.then()/.end().
    const workerAPromise = request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id })
      .then((res) => res);

    await workerAEnteredPromise;

    const payClaimedByA = await Payment.findOne({ orderId: order.id }).lean();
    expect(payClaimedByA.initiationStatus).toBe('INITIATING');
    const tokenA = payClaimedByA.initiationLeaseToken;
    expect(tokenA).toBeTruthy();

    // 2. Expire Worker A's lease in MongoDB
    await Payment.updateOne(
      { _id: payClaimedByA._id },
      { $set: { initiationLeaseExpiresAt: new Date(Date.now() - 5_000) } }
    );

    // 3. Worker B invokes the ACTUAL service endpoint, reclaims the expired lease, and commits
    const workerBRes = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });

    expect(workerBRes.status).toBe(200);
    expect(workerBRes.body.data.razorpayOrderId).toBe('order_WORKER_B_WINNER');

    const payAfterB = await Payment.findOne({ orderId: order.id }).lean();
    expect(payAfterB.razorpayOrderId).toBe('order_WORKER_B_WINNER');
    expect(payAfterB.initiationStatus).toBe('CREATED');
    expect(payAfterB.initiationAttemptCount).toBe(2);

    // 4. Now let Worker A's delayed provider response resolve
    releaseWorkerA();
    const workerARes = await workerAPromise;

    // 5. Worker A is strictly fenced out and does NOT overwrite Worker B's order ID
    expect(workerARes.status).toBe(409);
    expect(workerARes.body.error.code).toBe('PAYMENT_INITIATION_LEASE_LOST');

    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalPay.razorpayOrderId).toBe('order_WORKER_B_WINNER');
    expect(finalPay.initiationStatus).toBe('CREATED');
    expect(finalPay.orphanProviderOrderIds).toEqual(['order_WORKER_A_STALE']);
    expect((await Order.findById(order.id).lean()).needsManualReview).toBe(true);
  });

  it('persists ambiguous timeout state and blocks blind retry of Razorpay order creation', async () => {
    const customer = await createUserAndToken('customer', 'timeout@test.com');
    const variant = await seedVariant('PAY-TOUT', 40000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    const createSpy = vi
      .spyOn(rzpClient.orders, 'create')
      .mockRejectedValueOnce(new Error('ETIMEDOUT'));

    const first = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(first.status).toBe(503);
    expect(first.body.error.code).toBe('PAYMENT_INITIATION_AMBIGUOUS');

    const dbPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(dbPay.initiationStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(dbPay.initiationLastError).toMatch(/ETIMEDOUT/);
    expect((await Order.findById(order.id).lean()).needsManualReview).toBe(true);

    // Retry MUST be blocked without calling Razorpay a second time
    const retry = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('PAYMENT_INITIATION_PENDING_RECONCILIATION');
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects provider result and records orphan if order reservation expires while create-order is in flight', async () => {
    const customer = await createUserAndToken('customer', 'inflight@test.com');
    const variant = await seedVariant('PAY-INFLT', 42000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      // Simulate reservation expiring while Razorpay HTTP call is in flight
      await Order.updateOne(
        { _id: order.id },
        { $set: { orderStatus: 'EXPIRED', reservationStatus: 'EXPIRED', paymentStatus: 'VOID' } }
      );
      return { id: 'order_EXPIRED_INFLIGHT', amount: order.totalPaise, currency: 'INR' };
    });

    const res = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RESERVATION_EXPIRED');

    const dbPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(dbPay.razorpayOrderId).toBeUndefined();
    expect(dbPay.initiationStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(dbPay.orphanProviderOrderIds).toContain('order_EXPIRED_INFLIGHT');
    expect((await Order.findById(order.id).lean()).needsManualReview).toBe(true);
  });

  it('handles concurrent verify requests safely (same ID idempotent, different ID returns 409 conflict)', async () => {
    const customer = await createUserAndToken('customer', 'verrace@test.com');
    const variant = await seedVariant('PAY-VRACE', 50000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockResolvedValue({
      id: 'order_VRACE',
      amount: order.totalPaise,
      currency: 'INR',
    });

    await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });

    // 1. Concurrent DIFFERENT payment IDs -> exactly one 200, one 409 PAYMENT_ID_CONFLICT
    const [d1, d2] = await Promise.all([
      request(app)
        .post('/api/v1/payments/razorpay/verify')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          orderId: order.id,
          razorpayOrderId: 'order_VRACE',
          razorpayPaymentId: 'pay_ALPHA',
          razorpaySignature: signCheckout('order_VRACE', 'pay_ALPHA'),
        }),
      request(app)
        .post('/api/v1/payments/razorpay/verify')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          orderId: order.id,
          razorpayOrderId: 'order_VRACE',
          razorpayPaymentId: 'pay_BETA',
          razorpaySignature: signCheckout('order_VRACE', 'pay_BETA'),
        }),
    ]);

    expect([d1.status, d2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const loser = d1.status === 409 ? d1 : d2;
    expect(loser.body.error.code).toBe('PAYMENT_ID_CONFLICT');

    const winningPaymentId = (await Payment.findOne({ orderId: order.id }).lean()).razorpayPaymentId;
    expect(['pay_ALPHA', 'pay_BETA']).toContain(winningPaymentId);

    // 2. Concurrent SAME payment ID -> both return 200 idempotently
    const [s1, s2] = await Promise.all([
      request(app)
        .post('/api/v1/payments/razorpay/verify')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          orderId: order.id,
          razorpayOrderId: 'order_VRACE',
          razorpayPaymentId: winningPaymentId,
          razorpaySignature: signCheckout('order_VRACE', winningPaymentId),
        }),
      request(app)
        .post('/api/v1/payments/razorpay/verify')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          orderId: order.id,
          razorpayOrderId: 'order_VRACE',
          razorpayPaymentId: winningPaymentId,
          razorpaySignature: signCheckout('order_VRACE', winningPaymentId),
        }),
    ]);
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200);
  });

  it('serializes real concurrent cancellation with post-provider initiation persistence', async () => {
    const customer = await createUserAndToken('customer', 'cancrace@test.com');
    const variant = await seedVariant('PAY-CRACE', 40000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 2 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      // Allow real concurrent cancellation to race right against our commit tx
      await new Promise((r) => setTimeout(r, 40));
      return { id: 'order_CANCEL_RACE', amount: order.totalPaise, currency: 'INR' };
    });

    const [initRes, cancelRes] = await Promise.all([
      request(app)
        .post('/api/v1/payments/razorpay/create-order')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ orderId: order.id }),
      request(app)
        .post(`/api/v1/orders/${order.id}/cancel`)
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ reason: 'Changed mind' }),
    ]);

    const finalOrder = await Order.findById(order.id).lean();
    const finalPay = await Payment.findOne({ orderId: order.id }).lean();

    // Order is CANCELLED either way; initiation MUST NOT persist razorpayOrderId on cancelled order
    expect(finalOrder.orderStatus).toBe('CANCELLED');
    expect(cancelRes.status).toBe(200);
    expect(finalOrder.reservationStatus).toBe('RELEASED');

    if (initRes.status === 409) {
      expect(finalPay.razorpayOrderId).toBeUndefined();
      expect(finalPay.orphanProviderOrderIds).toContain('order_CANCEL_RACE');
      expect(finalOrder.needsManualReview).toBe(true);
    }

    const releases = await InventoryTransaction.find({
      orderId: order.id,
      type: { $in: ['RELEASE', 'EXPIRE_RELEASE'] },
    }).lean();
    expect(releases).toHaveLength(1);
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(0);
  });

  it('releases stock exactly once when definite provider rejection races with real expiry job', async () => {
    const customer = await createUserAndToken('customer', 'comprace@test.com');
    const variant = await seedVariant('PAY-COMP', 30000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 2 }],
        })
    ).body.data.order;

    // Set order near expiry so expiry job races directly against definite rejection compensation
    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 40));
      const err = new Error('Bad request');
      err.statusCode = 400;
      throw err;
    });

    const [initRes, expRes] = await Promise.all([
      request(app)
        .post('/api/v1/payments/razorpay/create-order')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ orderId: order.id }),
      expireOverdueReservations({
        batchSize: 10,
        now: new Date(Date.now() + 20 * 60 * 1000),
      }),
    ]);

    expect(initRes.status).toBe(502);
    expect(initRes.body.error.code).toBe('PAYMENT_GATEWAY_ERROR');

    const finalOrder = await Order.findById(order.id).lean();
    expect(['CANCELLED', 'EXPIRED']).toContain(finalOrder.orderStatus);
    expect(['RELEASED', 'EXPIRED']).toContain(finalOrder.reservationStatus);

    const releases = await InventoryTransaction.find({
      orderId: order.id,
      type: { $in: ['RELEASE', 'EXPIRE_RELEASE'] },
    }).lean();
    expect(releases).toHaveLength(1);
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(0);
    expect(expRes.expiredCount + (finalOrder.orderStatus === 'CANCELLED' ? 1 : 0)).toBe(1);
  });

  it('preserves reservation on ambiguous timeout without triggering definite-failure compensation', async () => {
    const customer = await createUserAndToken('customer', 'ambkeep@test.com');
    const variant = await seedVariant('PAY-AMBK', 30000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockRejectedValueOnce(new Error('ECONNRESET'));

    const res = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(res.status).toBe(503);

    const finalOrder = await Order.findById(order.id).lean();
    const dbVar = await ProductVariant.findById(variant._id).lean();
    expect(finalOrder.orderStatus).toBe('PENDING_PAYMENT');
    expect(finalOrder.reservationStatus).toBe('RESERVED');
    expect(finalOrder.needsManualReview).toBe(true);
    expect(dbVar.reservedQuantity).toBe(1);
    expect(await InventoryTransaction.countDocuments({ orderId: order.id, type: 'RELEASE' })).toBe(
      0
    );
  });

  it('races real expiry job against in-flight post-provider initiation persistence without double release or accepting an expired order', async () => {
    const customer = await createUserAndToken('customer', 'exprace@test.com');
    const variant = await seedVariant('PAY-EXPRACE', 45000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 2 }],
        })
    ).body.data.order;

    let enteredProvider;
    const enteredProviderPromise = new Promise((resolve) => {
      enteredProvider = resolve;
    });
    let releaseProvider;
    const providerGate = new Promise((resolve) => {
      releaseProvider = resolve;
    });

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      enteredProvider();
      await providerGate;
      return { id: 'order_EXP_RACE', amount: order.totalPaise, currency: 'INR' };
    });

    // 1. Start real create-order request and pause while provider call is in flight.
    // Invoke .then() immediately so Supertest dispatches the HTTP request before waiting on enteredProviderPromise.
    const initPromise = request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id })
      .then((res) => res);

    await enteredProviderPromise;

    // 2. Make the reservation eligible for expiry while provider call is still in flight
    await Order.updateOne(
      { _id: order.id },
      { $set: { reservationExpiresAt: new Date(Date.now() - 2_000) } }
    );

    // 3. Release provider response AND run real expireOverdueReservations concurrently
    releaseProvider();
    const [initRes, expiryResult] = await Promise.all([
      initPromise,
      expireOverdueReservations({ batchSize: 10 }),
    ]);

    // Conditional order write guarantees expiry wins and initiation cannot accept an expired order
    expect(initRes.status).toBe(409);
    expect(initRes.body.error.code).toBe('RESERVATION_EXPIRED');

    const finalOrder = await Order.findById(order.id).lean();
    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    const dbVar = await ProductVariant.findById(variant._id).lean();

    expect(finalPay.razorpayOrderId).toBeUndefined();
    expect(finalPay.orphanProviderOrderIds).toEqual(['order_EXP_RACE']);
    expect(finalPay.initiationStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(finalOrder.needsManualReview).toBe(true);

    if (finalOrder.orderStatus === 'EXPIRED') {
      expect(expiryResult.expiredCount).toBe(1);
      expect(finalOrder.reservationStatus).toBe('EXPIRED');
      expect(finalOrder.paymentStatus).toBe('VOID');
      expect(dbVar.reservedQuantity).toBe(0);

      const releaseEntries = await InventoryTransaction.find({
        orderId: order.id,
        type: { $in: ['RELEASE', 'EXPIRE_RELEASE'] },
      }).lean();
      expect(releaseEntries).toHaveLength(1);
      expect(releaseEntries[0].type).toBe('EXPIRE_RELEASE');
      expect(releaseEntries[0].reservedDelta).toBe(-2);
    } else {
      const secondSweep = await expireOverdueReservations({ batchSize: 10 });
      expect(secondSweep.expiredCount).toBe(1);
      const releaseEntries = await InventoryTransaction.find({
        orderId: order.id,
        type: { $in: ['RELEASE', 'EXPIRE_RELEASE'] },
      }).lean();
      expect(releaseEntries).toHaveLength(1);
    }
  });
});

describe('PAY-002 — Razorpay timeout bounding and lease safety', () => {
  afterEach(() => {
    process.env.RAZORPAY_TIMEOUT_MS = '10000';
    resetEnvCache();
    resetRazorpayClient();
  });

  async function waitForCondition(predicate, timeoutMs = 1500, stepMs = 15) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return true;
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
    return false;
  }

  it('applies bounded Axios timeout to Razorpay client strictly below the initiation lease', () => {
    expect(MAX_RAZORPAY_TIMEOUT_MS).toBeLessThan(INITIATION_LEASE_MS);

    const client = getRazorpayClient();
    expect(client.api?.rq?.defaults?.timeout).toBe(10_000);

    process.env.RAZORPAY_TIMEOUT_MS = '2500';
    resetEnvCache();
    const updatedClient = getRazorpayClient();
    expect(updatedClient).toBe(client);
    expect(updatedClient.api?.rq?.defaults?.timeout).toBe(2500);
  });

  it('classifies timeouts, 408, 429, network resets, and SDK normalizeError TypeErrors as ambiguous', () => {
    expect(isDefiniteProviderRejection(new RazorpayTimeoutError('orders.create', 1000))).toBe(false);
    expect(isDefiniteProviderRejection(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }))).toBe(false);
    expect(isDefiniteProviderRejection(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))).toBe(false);
    expect(isDefiniteProviderRejection(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBe(false);
    expect(
      isDefiniteProviderRejection(
        new TypeError("Cannot read properties of undefined (reading 'status')")
      )
    ).toBe(false);
    expect(isDefiniteProviderRejection({ statusCode: 408 })).toBe(false);
    expect(isDefiniteProviderRejection({ statusCode: 429 })).toBe(false);
    expect(isDefiniteProviderRejection({ error: { http_status_code: 408 } })).toBe(false);
    expect(isDefiniteProviderRejection({ statusCode: 500 })).toBe(false);
    expect(isDefiniteProviderRejection({ statusCode: 503 })).toBe(false);
    expect(isDefiniteProviderRejection({ statusCode: 400, isTimeout: true })).toBe(false);

    expect(isDefiniteProviderRejection({ statusCode: 400 })).toBe(true);
    expect(isDefiniteProviderRejection({ statusCode: 401 })).toBe(true);
    expect(isDefiniteProviderRejection({ statusCode: 422 })).toBe(true);
    expect(isDefiniteProviderRejection({ error: { http_status_code: 400 } })).toBe(true);
  });

  it('runs onLateResolve and onLateReject cleanly when runWithRazorpayTimeout fires before settlement', async () => {
    const fast = await runWithRazorpayTimeout(async () => 'ok', {
      timeoutMs: 100,
      operationName: 'test.fast',
    });
    expect(fast).toBe('ok');

    let resolveLate;
    let lateValue = null;
    await expect(
      runWithRazorpayTimeout(
        () =>
          new Promise((resolve) => {
            resolveLate = resolve;
          }),
        {
          timeoutMs: 25,
          operationName: 'test.lateResolve',
          onLateResolve: (val) => {
            lateValue = val;
          },
        }
      )
    ).rejects.toMatchObject({ name: 'RazorpayTimeoutError', code: 'RAZORPAY_TIMEOUT', isTimeout: true });

    resolveLate({ id: 'order_late_unit' });
    const captured = await waitForCondition(() => lateValue?.id === 'order_late_unit', 500, 10);
    expect(captured).toBe(true);

    let rejectLate;
    let lateErr = null;
    await expect(
      runWithRazorpayTimeout(
        () =>
          new Promise((_resolve, reject) => {
            rejectLate = reject;
          }),
        {
          timeoutMs: 25,
          operationName: 'test.lateReject',
          onLateReject: (err) => {
            lateErr = err;
          },
        }
      )
    ).rejects.toMatchObject({ code: 'RAZORPAY_TIMEOUT' });

    rejectLate(new Error('late network drop'));
    const rejectedHandled = await waitForCondition(() => lateErr?.message === 'late network drop', 500, 10);
    expect(rejectedHandled).toBe(true);
  });

  it('times out a hanging orders.create call, preserves reservation, blocks unsafe retry, and captures late response as orphan', async () => {
    process.env.RAZORPAY_TIMEOUT_MS = '1000';
    resetEnvCache();

    const customer = await createUserAndToken('customer', 'hang-timeout@test.com');
    const variant = await seedVariant('PAY-HANG', 48000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 2 }],
        })
    ).body.data.order;

    let releaseProvider;
    const providerGate = new Promise((resolve) => {
      releaseProvider = resolve;
    });

    const rzpClient = getRazorpayClient();
    const createSpy = vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      await providerGate;
      return { id: 'order_LATE_AFTER_TIMEOUT', amount: order.totalPaise, currency: 'INR' };
    });

    const startedAt = Date.now();
    const res = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    const elapsedMs = Date.now() - startedAt;

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PAYMENT_INITIATION_AMBIGUOUS');
    expect(elapsedMs).toBeGreaterThanOrEqual(950);
    expect(elapsedMs).toBeLessThan(5_000);

    const payAfterTimeout = await Payment.findOne({ orderId: order.id }).lean();
    const orderAfterTimeout = await Order.findById(order.id).lean();
    const varAfterTimeout = await ProductVariant.findById(variant._id).lean();
    expect(payAfterTimeout.initiationStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(payAfterTimeout.initiationLeaseToken).toBeNull();
    expect(payAfterTimeout.razorpayOrderId).toBeUndefined();
    expect(payAfterTimeout.initiationLastError).toMatch(/timed out after 1000ms/i);
    expect(orderAfterTimeout.orderStatus).toBe('PENDING_PAYMENT');
    expect(orderAfterTimeout.reservationStatus).toBe('RESERVED');
    expect(orderAfterTimeout.needsManualReview).toBe(true);
    expect(varAfterTimeout.reservedQuantity).toBe(2);
    expect(await InventoryTransaction.countDocuments({ orderId: order.id, type: 'RELEASE' })).toBe(0);

    // Unsafe retry is blocked without triggering another provider call
    const retry = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('PAYMENT_INITIATION_PENDING_RECONCILIATION');
    expect(createSpy).toHaveBeenCalledTimes(1);

    // Provider finishes AFTER local timeout fired -> recorded as orphan without overwriting state
    releaseProvider();
    const orphanCaptured = await waitForCondition(async () => {
      const latest = await Payment.findOne({ orderId: order.id }).lean();
      return latest?.orphanProviderOrderIds?.includes('order_LATE_AFTER_TIMEOUT');
    });
    expect(orphanCaptured).toBe(true);

    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalPay.razorpayOrderId).toBeUndefined();
    expect(finalPay.initiationStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect((await Order.findById(order.id).lean()).needsManualReview).toBe(true);
  });

  it('captures late provider response into orphanProviderOrderIds without overwriting a newer committed order ID', async () => {
    process.env.RAZORPAY_TIMEOUT_MS = '1000';
    resetEnvCache();

    const customer = await createUserAndToken('customer', 'late-winner@test.com');
    const variant = await seedVariant('PAY-LATEWIN', 39000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    let releaseProvider;
    const providerGate = new Promise((resolve) => {
      releaseProvider = resolve;
    });

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      await providerGate;
      return { id: 'order_STALE_LATE_A', amount: order.totalPaise, currency: 'INR' };
    });

    const res = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(res.status).toBe(503);

    // Simulate a newer worker having reconciled/committed a winning provider order ID
    await Payment.updateOne(
      { orderId: order.id },
      {
        $set: {
          razorpayOrderId: 'order_WINNER_B',
          status: 'PENDING',
          initiationStatus: 'CREATED',
          initiationLeaseToken: null,
          initiationLeaseExpiresAt: null,
        },
      }
    );

    releaseProvider();
    const orphanCaptured = await waitForCondition(async () => {
      const latest = await Payment.findOne({ orderId: order.id }).lean();
      return latest?.orphanProviderOrderIds?.includes('order_STALE_LATE_A');
    });
    expect(orphanCaptured).toBe(true);

    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalPay.razorpayOrderId).toBe('order_WINNER_B');
    expect(finalPay.initiationStatus).toBe('CREATED');
    expect(finalPay.orphanProviderOrderIds).toContain('order_STALE_LATE_A');
    expect((await Order.findById(order.id).lean()).needsManualReview).toBe(true);
  });

  it('handles late provider rejection after timeout without unhandled rejection', async () => {
    process.env.RAZORPAY_TIMEOUT_MS = '1000';
    resetEnvCache();

    const customer = await createUserAndToken('customer', 'late-rej@test.com');
    const variant = await seedVariant('PAY-LATEREJ', 35000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    let rejectProvider;
    const providerGate = new Promise((_resolve, reject) => {
      rejectProvider = reject;
    });

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(() => providerGate);

    const res = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(res.status).toBe(503);

    rejectProvider(new Error('Socket hang up'));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalPay.initiationStatus).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(finalPay.orphanProviderOrderIds || []).toEqual([]);
  });

  it.each([
    ['HTTP 408 timeout', Object.assign(new Error('Request Timeout'), { statusCode: 408 })],
    ['HTTP 429 rate limit', Object.assign(new Error('Too Many Requests'), { statusCode: 429 })],
    [
      'SDK normalizeError TypeError on missing response',
      new TypeError("Cannot read properties of undefined (reading 'status')"),
    ],
  ])('treats %s as ambiguous and preserves inventory reservation', async (label, err) => {
    const slugTag = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 12);
    const customer = await createUserAndToken('customer', `amb-${slugTag}@test.com`);
    const variant = await seedVariant(`AMB-${slugTag.toUpperCase()}`, 32000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockRejectedValueOnce(err);

    const res = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PAYMENT_INITIATION_AMBIGUOUS');

    const finalOrder = await Order.findById(order.id).lean();
    expect(finalOrder.orderStatus).toBe('PENDING_PAYMENT');
    expect(finalOrder.reservationStatus).toBe('RESERVED');
    expect(finalOrder.needsManualReview).toBe(true);
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(1);
    expect(await InventoryTransaction.countDocuments({ orderId: order.id, type: 'RELEASE' })).toBe(0);
  });

  it('still compensates and releases stock on definite 422 provider rejection', async () => {
    const customer = await createUserAndToken('customer', 'def-422@test.com');
    const variant = await seedVariant('PAY-DEF422', 31000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 2 }],
        })
    ).body.data.order;

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockRejectedValueOnce(
      Object.assign(new Error('Unprocessable Entity'), { statusCode: 422 })
    );

    const res = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PAYMENT_GATEWAY_ERROR');

    const finalOrder = await Order.findById(order.id).lean();
    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalOrder.orderStatus).toBe('CANCELLED');
    expect(finalOrder.paymentStatus).toBe('VOID');
    expect(finalOrder.reservationStatus).toBe('RELEASED');
    expect(finalPay.status).toBe('FAILED');
    expect(finalPay.initiationStatus).toBe('FAILED');
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(0);
    expect(await InventoryTransaction.countDocuments({ orderId: order.id, type: 'RELEASE' })).toBe(1);
  });
});

describe('Phase 6B.3.2.1 — Late Razorpay order reconciliation consistency', () => {
  afterEach(() => {
    process.env.RAZORPAY_TIMEOUT_MS = '10000';
    resetEnvCache();
    resetRazorpayClient();
  });

  async function waitForCondition(predicate, timeoutMs = 1500, stepMs = 15) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return true;
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
    return false;
  }

  it('removes a late orphan ID when reconciliation promotes it to canonical, preserves unrelated orphans, and reconciles only genuine orphans', async () => {
    process.env.RAZORPAY_TIMEOUT_MS = '1000';
    resetEnvCache();

    const customer = await createUserAndToken('customer', 'rec-promote@test.com');
    const variant = await seedVariant('PAY-RECPROM', 46000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    let releaseProvider;
    const providerGate = new Promise((resolve) => {
      releaseProvider = resolve;
    });

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      await providerGate;
      return { id: 'order_LATE_CANONICAL', amount: order.totalPaise, currency: 'INR' };
    });

    const initRes = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(initRes.status).toBe(503);
    expect(initRes.body.error.code).toBe('PAYMENT_INITIATION_AMBIGUOUS');

    // 1. Late response arrives while no canonical ID exists -> recorded as orphan
    releaseProvider();
    const orphanAdded = await waitForCondition(async () => {
      const latest = await Payment.findOne({ orderId: order.id }).lean();
      return latest?.orphanProviderOrderIds?.includes('order_LATE_CANONICAL');
    });
    expect(orphanAdded).toBe(true);

    // Seed an unrelated genuine orphan ID alongside the late ID
    await Payment.updateOne(
      { orderId: order.id },
      { $addToSet: { orphanProviderOrderIds: 'order_GENUINE_ORPHAN' } }
    );

    // 2. Reconciliation discovers order_LATE_CANONICAL and promotes it to canonical in one atomic tx update
    vi.spyOn(rzpClient.orders, 'all').mockResolvedValueOnce({
      items: [
        {
          id: 'order_LATE_CANONICAL',
          receipt: order.orderNumber,
          amount: order.totalPaise,
          currency: 'INR',
        },
      ],
    });

    const recInit = await reconcileAmbiguousInitiations();
    expect(recInit.scanned).toBe(1);
    expect(recInit.resolvedCount).toBe(1);

    const payAfterPromote = await Payment.findOne({ orderId: order.id }).lean();
    expect(payAfterPromote.razorpayOrderId).toBe('order_LATE_CANONICAL');
    expect(payAfterPromote.initiationStatus).toBe('CREATED');
    expect(payAfterPromote.status).toBe('PENDING');
    // Canonical ID removed; unrelated genuine orphan preserved
    expect(payAfterPromote.orphanProviderOrderIds).toEqual(['order_GENUINE_ORPHAN']);

    // 3. Orphan reconciliation must skip the canonical order and still process the genuine orphan
    const fetchPaymentsSpy = vi
      .spyOn(rzpClient.orders, 'fetchPayments')
      .mockImplementation(async (oid) => {
        if (oid === 'order_LATE_CANONICAL') {
          return {
            items: [
              {
                id: 'pay_canonical_should_not_be_orphan',
                order_id: 'order_LATE_CANONICAL',
                status: 'captured',
                amount: order.totalPaise,
                currency: 'INR',
                method: 'card',
                captured_at: Math.floor(Date.now() / 1000),
              },
            ],
          };
        }
        return {
          items: [
            {
              id: 'pay_genuine_orphan_1',
              order_id: 'order_GENUINE_ORPHAN',
              status: 'captured',
              amount: order.totalPaise,
              currency: 'INR',
              method: 'upi',
              captured_at: Math.floor(Date.now() / 1000),
            },
          ],
        };
      });

    const recOrphan = await reconcileOrphanProviderOrders();
    expect(recOrphan.scanned).toBe(1);
    expect(recOrphan.capturedOrphansFound).toBe(1);
    expect(fetchPaymentsSpy).toHaveBeenCalledTimes(1);
    expect(fetchPaymentsSpy).toHaveBeenCalledWith('order_GENUINE_ORPHAN');

    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalPay.razorpayOrderId).toBe('order_LATE_CANONICAL');
    expect(finalPay.orphanProviderOrderIds).toEqual(['order_GENUINE_ORPHAN']);
    expect(finalPay.orphanPaymentDetails).toHaveLength(1);
    expect(finalPay.orphanPaymentDetails[0].razorpayOrderId).toBe('order_GENUINE_ORPHAN');
    expect(finalPay.orphanPaymentDetails[0].razorpayPaymentId).toBe('pay_genuine_orphan_1');
  });

  it('skips orphan payment reconciliation completely when the only late ID is promoted to canonical', async () => {
    process.env.RAZORPAY_TIMEOUT_MS = '1000';
    resetEnvCache();

    const customer = await createUserAndToken('customer', 'rec-onlycanon@test.com');
    const variant = await seedVariant('PAY-RECONLY', 41000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    let releaseProvider;
    const providerGate = new Promise((resolve) => {
      releaseProvider = resolve;
    });

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      await providerGate;
      return { id: 'order_ONLY_CANONICAL', amount: order.totalPaise, currency: 'INR' };
    });

    const initRes = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(initRes.status).toBe(503);

    releaseProvider();
    expect(
      await waitForCondition(async () => {
        const latest = await Payment.findOne({ orderId: order.id }).lean();
        return latest?.orphanProviderOrderIds?.includes('order_ONLY_CANONICAL');
      })
    ).toBe(true);

    vi.spyOn(rzpClient.orders, 'all').mockResolvedValueOnce({
      items: [
        {
          id: 'order_ONLY_CANONICAL',
          receipt: order.orderNumber,
          amount: order.totalPaise,
          currency: 'INR',
        },
      ],
    });
    const fetchPaymentsSpy = vi.spyOn(rzpClient.orders, 'fetchPayments');

    const recInit = await reconcileAmbiguousInitiations();
    expect(recInit.resolvedCount).toBe(1);

    const recOrphan = await reconcileOrphanProviderOrders();
    expect(recOrphan.scanned).toBe(0);
    expect(recOrphan.capturedOrphansFound).toBe(0);
    expect(fetchPaymentsSpy).not.toHaveBeenCalled();

    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalPay.razorpayOrderId).toBe('order_ONLY_CANONICAL');
    expect(finalPay.orphanProviderOrderIds).toEqual([]);
    expect(finalPay.orphanPaymentDetails || []).toEqual([]);
  });

  it('does not re-add the canonical razorpayOrderId when a late callback executes after reconciliation', async () => {
    process.env.RAZORPAY_TIMEOUT_MS = '1000';
    resetEnvCache();

    const customer = await createUserAndToken('customer', 'rec-canonfirst@test.com');
    const variant = await seedVariant('PAY-RECFIRST', 43000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    let releaseProvider;
    const providerGate = new Promise((resolve) => {
      releaseProvider = resolve;
    });

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      await providerGate;
      return { id: 'order_CANONICAL_FIRST', amount: order.totalPaise, currency: 'INR' };
    });

    const initRes = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(initRes.status).toBe(503);

    // Reconciliation runs BEFORE the late provider response resolves
    vi.spyOn(rzpClient.orders, 'all').mockResolvedValueOnce({
      items: [
        {
          id: 'order_CANONICAL_FIRST',
          receipt: order.orderNumber,
          amount: order.totalPaise,
          currency: 'INR',
        },
      ],
    });
    const recInit = await reconcileAmbiguousInitiations();
    expect(recInit.resolvedCount).toBe(1);

    const payBeforeLate = await Payment.findOne({ orderId: order.id }).lean();
    expect(payBeforeLate.razorpayOrderId).toBe('order_CANONICAL_FIRST');
    expect(payBeforeLate.orphanProviderOrderIds || []).toEqual([]);

    // Wrap real Payment.updateOne so we deterministically wait for the conditional write to finish
    const origUpdateOne = Payment.updateOne.bind(Payment);
    let lateWriteDone;
    const lateWritePromise = new Promise((resolve) => {
      lateWriteDone = resolve;
    });
    vi.spyOn(Payment, 'updateOne').mockImplementation(async (filter, update, options) => {
      const result = await origUpdateOne(filter, update, options);
      if (update?.$addToSet?.orphanProviderOrderIds === 'order_CANONICAL_FIRST') {
        lateWriteDone(result);
      }
      return result;
    });

    releaseProvider();
    const lateUpdateResult = await lateWritePromise;
    expect(lateUpdateResult.matchedCount).toBe(0);

    // Wait one micro-cycle to ensure no follow-up orphan writes happen
    await new Promise((resolve) => setTimeout(resolve, 30));

    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalPay.razorpayOrderId).toBe('order_CANONICAL_FIRST');
    expect(finalPay.initiationStatus).toBe('CREATED');
    expect(finalPay.orphanProviderOrderIds || []).toEqual([]);

    const recOrphan = await reconcileOrphanProviderOrders();
    expect(recOrphan.scanned).toBe(0);
  });

  it('never leaves the same provider order ID in both razorpayOrderId and orphanProviderOrderIds under concurrent late resolve and reconciliation', async () => {
    process.env.RAZORPAY_TIMEOUT_MS = '1000';
    resetEnvCache();

    const customer = await createUserAndToken('customer', 'rec-race@test.com');
    const variant = await seedVariant('PAY-RECRACE', 44000, 5);

    const order = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        })
    ).body.data.order;

    let releaseProvider;
    const providerGate = new Promise((resolve) => {
      releaseProvider = resolve;
    });

    const rzpClient = getRazorpayClient();
    vi.spyOn(rzpClient.orders, 'create').mockImplementation(async () => {
      await providerGate;
      return { id: 'order_RACE_SAME', amount: order.totalPaise, currency: 'INR' };
    });

    const initRes = await request(app)
      .post('/api/v1/payments/razorpay/create-order')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ orderId: order.id });
    expect(initRes.status).toBe(503);

    vi.spyOn(rzpClient.orders, 'all').mockResolvedValueOnce({
      items: [
        {
          id: 'order_RACE_SAME',
          receipt: order.orderNumber,
          amount: order.totalPaise,
          currency: 'INR',
        },
      ],
    });

    const origUpdateOne = Payment.updateOne.bind(Payment);
    let lateWriteDone;
    const lateWritePromise = new Promise((resolve) => {
      lateWriteDone = resolve;
    });
    vi.spyOn(Payment, 'updateOne').mockImplementation(async (filter, update, options) => {
      const result = await origUpdateOne(filter, update, options);
      if (update?.$addToSet?.orphanProviderOrderIds === 'order_RACE_SAME') {
        lateWriteDone(result);
      }
      return result;
    });

    // Fire late response resolution and real transactional reconciliation concurrently
    releaseProvider();
    const [recResult] = await Promise.all([
      reconcileAmbiguousInitiations(),
      lateWritePromise,
    ]);
    expect(recResult.resolvedCount).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 30));

    const finalPay = await Payment.findOne({ orderId: order.id }).lean();
    expect(finalPay.razorpayOrderId).toBe('order_RACE_SAME');
    expect(finalPay.initiationStatus).toBe('CREATED');
    expect(finalPay.orphanProviderOrderIds || []).not.toContain('order_RACE_SAME');
  });
});
