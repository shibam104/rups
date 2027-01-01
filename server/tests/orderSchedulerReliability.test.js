import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { SchedulerLease } from '../src/jobs/schedulerLease.model.js';
import {
  acquireSchedulerLease,
  createReconciliationScheduler,
  releaseSchedulerLease,
  renewSchedulerLease,
} from '../src/jobs/scheduler.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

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

async function seedVariant(sku = 'ORD-REL-1', pricePaise = 59900, stock = 10) {
  const cat = await Category.create({ name: `Cat ${sku}`, slug: `cat-${sku.toLowerCase()}`, isActive: true });
  const brand = await Brand.create({ name: `Brand ${sku}`, slug: `brand-${sku.toLowerCase()}`, isActive: true });
  const product = await Product.create({
    name: `Prod ${sku}`,
    slug: `prod-${sku.toLowerCase()}`,
    description: 'Order reliability test product',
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

describe('ORDER-001 — Admin order detail operational DTO & role-based visibility', () => {
  it('exposes provider, refund reconciliation, and orphan metadata strictly to admin while hiding them from staff, customer, and guest', async () => {
    const admin = await createUserAndToken('admin', 'ord-admin@test.com');
    const staff = await createUserAndToken('staff', 'ord-staff@test.com');
    const customer = await createUserAndToken('customer', 'ord-cust@test.com');
    const variant = await seedVariant('ORD-DTO-1', 64900, 10);

    // 1. Registered customer order with full provider/refund/orphan metadata
    const custCreate = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        paymentMethod: 'RAZORPAY',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    const order = custCreate.body.data.order;

    const checkedAt = new Date('2027-01-01T08:00:00.000Z');
    const reqAt = new Date('2027-01-01T08:05:00.000Z');
    const procAt = new Date('2027-01-01T08:15:00.000Z');
    const authAt = new Date('2027-01-01T07:55:00.000Z');
    const orphCapAt = new Date('2027-01-01T07:56:00.000Z');

    await Order.updateOne({ _id: order.id }, { $set: { needsManualReview: true } });
    await Payment.updateOne(
      { orderId: order.id },
      {
        $set: {
          razorpayOrderId: 'order_CANON_123',
          razorpayPaymentId: 'pay_CANON_456',
          razorpayRefundId: 'rfnd_CANON_789',
          initiationStatus: 'CREATED',
          initiationAttemptCount: 2,
          initiationLeaseToken: 'SECRET_LEASE_TOKEN_DO_NOT_EXPOSE',
          initiationLastError: 'Transient retry note',
          reconciliationLastCheckedAt: checkedAt,
          authorizedAt: authAt,
          status: 'REFUNDED',
          refundStatus: 'PROCESSED',
          refundIdempotencyKey: 'SECRET_REFUND_IDEM_KEY',
          refundRequestedAt: reqAt,
          refundRequestedBy: admin.user._id,
          refundReason: 'Customer requested cancellation',
          refundAttemptCount: 1,
          refundLastCheckedAt: checkedAt,
          refundProcessedAt: procAt,
          refundFailureReason: 'Previous timeout resolved',
          failureCode: 'GATEWAY_WARN',
          failureDescription: 'Earlier attempt failed',
          orphanProviderOrderIds: ['order_ORPH_999'],
          orphanPaymentDetails: [
            {
              razorpayOrderId: 'order_ORPH_999',
              razorpayPaymentId: 'pay_ORPH_888',
              amountPaise: order.totalPaise,
              currency: 'INR',
              method: 'upi',
              status: 'captured',
              refundStatus: 'UNKNOWN_PENDING_RECONCILIATION',
              refundIdempotencyKey: 'SECRET_ORPHAN_IDEM_KEY',
              razorpayRefundId: 'rfnd_ORPH_777',
              refundRequestedAt: reqAt,
              refundRequestedBy: admin.user._id,
              refundReason: 'Duplicate payment refund',
              refundAttemptCount: 1,
              refundLastCheckedAt: checkedAt,
              refundProcessedAt: null,
              refundFailureReason: 'Provider timeout during refund',
              capturedAt: orphCapAt,
              recordedAt: orphCapAt,
            },
          ],
        },
      }
    );

    // Unauthenticated & customer denied on admin order detail endpoint
    expect((await request(app).get(`/api/v1/admin/orders/${order.id}`)).status).toBe(401);
    expect(
      (
        await request(app)
          .get(`/api/v1/admin/orders/${order.id}`)
          .set('Authorization', `Bearer ${customer.token}`)
      ).status
    ).toBe(403);

    // ADMIN receives complete operational metadata (minus secrets/lease tokens/idempotency keys)
    const adminRes = await request(app)
      .get(`/api/v1/admin/orders/${order.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.orderNumber).toBe(order.orderNumber);
    expect(adminRes.body.data.needsManualReview).toBe(true);
    expect(adminRes.body.data.customerSnapshot.email).toBe('ord-cust@test.com');

    const adminPay = adminRes.body.data.payments[0];
    expect(adminPay.razorpayOrderId).toBe('order_CANON_123');
    expect(adminPay.razorpayPaymentId).toBe('pay_CANON_456');
    expect(adminPay.razorpayRefundId).toBe('rfnd_CANON_789');
    expect(adminPay.initiationStatus).toBe('CREATED');
    expect(adminPay.initiationAttemptCount).toBe(2);
    expect(adminPay.initiationLastError).toBe('Transient retry note');
    expect(adminPay.reconciliationLastCheckedAt).toBe(checkedAt.toISOString());
    expect(adminPay.authorizedAt).toBe(authAt.toISOString());
    expect(adminPay.refundRequestedAt).toBe(reqAt.toISOString());
    expect(adminPay.refundRequestedBy).toBe(admin.user._id.toString());
    expect(adminPay.refundReason).toBe('Customer requested cancellation');
    expect(adminPay.refundAttemptCount).toBe(1);
    expect(adminPay.refundLastCheckedAt).toBe(checkedAt.toISOString());
    expect(adminPay.refundProcessedAt).toBe(procAt.toISOString());
    expect(adminPay.refundFailureReason).toBe('Previous timeout resolved');
    expect(adminPay.failureCode).toBe('GATEWAY_WARN');
    expect(adminPay.failureDescription).toBe('Earlier attempt failed');
    expect(adminPay.orphanProviderOrderIds).toEqual(['order_ORPH_999']);
    expect(adminPay.orphanPaymentDetails).toHaveLength(1);
    expect(adminPay.orphanPaymentDetails[0]).toMatchObject({
      razorpayOrderId: 'order_ORPH_999',
      razorpayPaymentId: 'pay_ORPH_888',
      razorpayRefundId: 'rfnd_ORPH_777',
      refundStatus: 'UNKNOWN_PENDING_RECONCILIATION',
      refundFailureReason: 'Provider timeout during refund',
    });

    // Secrets / internal tokens never exposed even to admin
    const adminRaw = JSON.stringify(adminRes.body);
    expect(adminRaw).not.toContain('SECRET_LEASE_TOKEN_DO_NOT_EXPOSE');
    expect(adminRaw).not.toContain('SECRET_REFUND_IDEM_KEY');
    expect(adminRaw).not.toContain('SECRET_ORPHAN_IDEM_KEY');
    expect(adminPay.initiationLeaseToken).toBeUndefined();
    expect(adminPay.refundIdempotencyKey).toBeUndefined();
    expect(adminPay.orphanPaymentDetails[0].refundIdempotencyKey).toBeUndefined();

    // STAFF gets only lean pickup/collection fields (no email, no provider/refund/orphan metadata)
    const staffRes = await request(app)
      .get(`/api/v1/admin/orders/${order.id}`)
      .set('Authorization', `Bearer ${staff.token}`);
    expect(staffRes.status).toBe(200);
    expect(staffRes.body.data.customerSnapshot).toEqual({
      name: 'customer user',
      phone: '9876543210',
    });
    const staffPay = staffRes.body.data.payments[0];
    expect(staffPay.razorpayOrderId).toBeUndefined();
    expect(staffPay.razorpayPaymentId).toBeUndefined();
    expect(staffPay.razorpayRefundId).toBeUndefined();
    expect(staffPay.refundLastCheckedAt).toBeUndefined();
    expect(staffPay.refundProcessedAt).toBeUndefined();
    expect(staffPay.refundFailureReason).toBeUndefined();
    expect(staffPay.orphanProviderOrderIds).toBeUndefined();
    expect(staffPay.orphanPaymentDetails).toBeUndefined();
    expect(JSON.stringify(staffRes.body)).not.toContain('order_CANON_123');
    expect(JSON.stringify(staffRes.body)).not.toContain('order_ORPH_999');

    // CUSTOMER order detail does NOT expose provider/orphan metadata
    const custRes = await request(app)
      .get(`/api/v1/orders/${order.id}`)
      .set('Authorization', `Bearer ${customer.token}`);
    expect(custRes.status).toBe(200);
    expect(custRes.body.data.payments[0].razorpayOrderId).toBeUndefined();
    expect(custRes.body.data.payments[0].orphanPaymentDetails).toBeUndefined();
    expect(JSON.stringify(custRes.body)).not.toContain('order_CANON_123');
    expect(JSON.stringify(custRes.body)).not.toContain('order_ORPH_999');

    // 2. Guest order with minimal payment fields (safe null/empty defaults for admin)
    const guestCreate = await request(app)
      .post('/api/v1/orders')
      .send({
        paymentMethod: 'PAY_AT_STORE',
        guest: { name: 'Guest Shopper', email: 'guest@test.com', phone: '9876500000' },
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    const guestOrder = guestCreate.body.data.order;
    const guestToken = guestCreate.body.data.guestAccessToken;

    await Payment.updateOne(
      { orderId: guestOrder.id },
      { $set: { razorpayOrderId: 'order_INTERNAL_CHECK' } }
    );
    const guestLookup = await request(app)
      .get(`/api/v1/orders/guest?orderNumber=${guestOrder.orderNumber}`)
      .set('X-Guest-Token', guestToken);
    expect(guestLookup.status).toBe(200);
    expect(guestLookup.body.data.payments[0].razorpayOrderId).toBeUndefined();
    expect(JSON.stringify(guestLookup.body)).not.toContain('order_INTERNAL_CHECK');
    expect(JSON.stringify(guestLookup.body)).not.toContain(guestToken);

    // Clear back to minimal Pay-at-Store record to verify safe missing-field serialization
    await Payment.updateOne(
      { orderId: guestOrder.id },
      { $unset: { razorpayOrderId: '' } }
    );
    const adminGuestRes = await request(app)
      .get(`/api/v1/admin/orders/${guestOrder.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(adminGuestRes.status).toBe(200);
    expect(adminGuestRes.body.data.payments[0]).toMatchObject({
      razorpayOrderId: null,
      razorpayPaymentId: null,
      razorpayRefundId: null,
      refundLastCheckedAt: null,
      refundProcessedAt: null,
      refundFailureReason: null,
      orphanProviderOrderIds: [],
      orphanPaymentDetails: [],
    });
  });
});

describe('SCHED-001 — MongoDB distributed scheduler lease coordination', () => {
  it('allows strictly one concurrent instance to acquire the lease and execute a cycle', async () => {
    const now = new Date('2027-01-01T10:00:00.000Z');
    const [a, b] = await Promise.all([
      acquireSchedulerLease({ leaseName: 'test_race', ownerId: 'inst-a', leaseMs: 30_000, now }),
      acquireSchedulerLease({ leaseName: 'test_race', ownerId: 'inst-b', leaseMs: 30_000, now }),
    ]);

    expect([a.acquired, b.acquired].filter(Boolean)).toHaveLength(1);
    expect([a.acquired, b.acquired].filter((v) => !v)).toHaveLength(1);

    // Two concurrent schedulers calling triggerRun(): exactly one runs tasks, the other skips with lease_held
    let taskExecutions = 0;
    let releaseTask;
    const taskGate = new Promise((resolve) => {
      releaseTask = resolve;
    });

    const schedA = createReconciliationScheduler({
      leaseName: 'cycle_race',
      ownerId: 'replica-a',
      leaseMs: 30_000,
      tasks: [
        {
          name: 'slowJob',
          run: async () => {
            taskExecutions += 1;
            await taskGate;
            return { ok: true };
          },
        },
      ],
    });
    const schedB = createReconciliationScheduler({
      leaseName: 'cycle_race',
      ownerId: 'replica-b',
      leaseMs: 30_000,
      tasks: [
        {
          name: 'slowJob',
          run: async () => {
            taskExecutions += 1;
            await taskGate;
            return { ok: true };
          },
        },
      ],
    });

    const runA = schedA.triggerRun();
    const runB = schedB.triggerRun();
    await new Promise((r) => setTimeout(r, 40));

    // Local overlap guard still skips on the running instance
    expect(await (schedA.isRunning() ? schedA.triggerRun() : schedB.triggerRun())).toEqual({
      skipped: 'overlap',
    });

    releaseTask();
    const [resA, resB] = await Promise.all([runA, runB]);
    expect(taskExecutions).toBe(1);
    expect([resA.skipped, resB.skipped].filter((v) => v === 'lease_held')).toHaveLength(1);

    await schedA.stop();
    await schedB.stop();
  });

  it('renews lease, fences stale owners from renewing/releasing newer leases, and recovers after crash/expiry', async () => {
    const t0 = new Date('2027-01-01T10:00:00.000Z');
    const ownerA = await acquireSchedulerLease({
      leaseName: 'fence_test',
      ownerId: 'owner-a',
      leaseMs: 20_000,
      now: t0,
    });
    expect(ownerA.acquired).toBe(true);

    // Owner A renews while active
    const renewedA = await renewSchedulerLease({
      leaseName: 'fence_test',
      leaseToken: ownerA.leaseToken,
      leaseMs: 20_000,
      now: new Date(t0.getTime() + 10_000),
    });
    expect(renewedA.renewed).toBe(true);
    expect(renewedA.expiresAt.getTime()).toBe(t0.getTime() + 30_000);

    // Owner A crashes; lease expires -> Owner B takes over
    const tExpired = new Date(t0.getTime() + 31_000);
    const ownerB = await acquireSchedulerLease({
      leaseName: 'fence_test',
      ownerId: 'owner-b',
      leaseMs: 20_000,
      now: tExpired,
    });
    expect(ownerB.acquired).toBe(true);
    expect(ownerB.leaseToken).not.toBe(ownerA.leaseToken);

    // Stale Owner A CANNOT renew or release Owner B's lease
    const staleRenew = await renewSchedulerLease({
      leaseName: 'fence_test',
      leaseToken: ownerA.leaseToken,
      leaseMs: 20_000,
      now: tExpired,
    });
    expect(staleRenew.renewed).toBe(false);

    const staleRelease = await releaseSchedulerLease({
      leaseName: 'fence_test',
      leaseToken: ownerA.leaseToken,
    });
    expect(staleRelease.released).toBe(false);

    const dbLease = await SchedulerLease.findById('fence_test').lean();
    expect(dbLease.ownerId).toBe('owner-b');
    expect(dbLease.leaseToken).toBe(ownerB.leaseToken);

    // Legitimate Owner B releases cleanly
    expect(
      (await releaseSchedulerLease({ leaseName: 'fence_test', leaseToken: ownerB.leaseToken }))
        .released
    ).toBe(true);
  });

  it('renews lease during long-running execution, halts remaining tasks on lease loss, and fails closed on DB error', async () => {
    // 1. Long-running cycle heartbeats and extends lease before finishing
    const schedLong = createReconciliationScheduler({
      leaseName: 'long_run',
      ownerId: 'long-owner',
      leaseMs: 120,
      renewIntervalMs: 35,
      tasks: [
        {
          name: 'longTask',
          run: async () => {
            await new Promise((r) => setTimeout(r, 150));
            return { done: true };
          },
        },
      ],
    });
    const longRes = await schedLong.triggerRun();
    expect(longRes.longTask).toEqual({ done: true });
    expect(schedLong.getLeaseLostCount()).toBe(0);
    await schedLong.stop();

    // 2. Lease stolen mid-cycle -> renewal fails, subsequent task is halted
    let secondTaskRan = false;
    const schedStolen = createReconciliationScheduler({
      leaseName: 'stolen_run',
      ownerId: 'stolen-owner',
      leaseMs: 200,
      renewIntervalMs: 25,
      tasks: [
        {
          name: 'firstTask',
          run: async () => {
            await SchedulerLease.updateOne(
              { _id: 'stolen_run' },
              { $set: { ownerId: 'attacker-or-new-owner', leaseToken: 'new-token-xyz' } }
            );
            await new Promise((r) => setTimeout(r, 80));
            return { ok: true };
          },
        },
        {
          name: 'secondTask',
          run: async () => {
            secondTaskRan = true;
            return { ok: true };
          },
        },
      ],
    });
    const stolenSummary = await schedStolen.triggerRun();
    expect(stolenSummary._abortedReason).toBe('lease_lost');
    expect(secondTaskRan).toBe(false);
    expect(schedStolen.getLeaseLostCount()).toBeGreaterThanOrEqual(1);
    // New owner's lease was NOT released by stale scheduler
    expect((await SchedulerLease.findById('stolen_run').lean()).leaseToken).toBe('new-token-xyz');
    await schedStolen.stop();

    // 3. Lease acquisition DB error fails closed without running any tasks
    let ranOnError = false;
    vi.spyOn(SchedulerLease, 'findOneAndUpdate').mockRejectedValueOnce(
      new Error('MongoNetworkError')
    );
    const schedErr = createReconciliationScheduler({
      leaseName: 'err_run',
      ownerId: 'err-owner',
      tasks: [
        {
          name: 'neverRun',
          run: async () => {
            ranOnError = true;
          },
        },
      ],
    });
    const errRes = await schedErr.triggerRun();
    expect(errRes).toEqual({ skipped: 'lease_error' });
    expect(ranOnError).toBe(false);
    expect(schedErr.getSkippedLeaseErrors()).toBe(1);
    await schedErr.stop();
  });

  it('keeps renewing the lease while draining an active task during graceful stop(), blocks competing replicas, prevents subsequent tasks/cycles, and releases only after completion', async () => {
    let taskEntered;
    const taskEnteredPromise = new Promise((resolve) => {
      taskEntered = resolve;
    });
    let releaseTask;
    const taskGate = new Promise((resolve) => {
      releaseTask = resolve;
    });
    let renewalCountDuringDrain = 0;
    let resolveTwoRenewals;
    const twoRenewalsPromise = new Promise((resolve) => {
      resolveTwoRenewals = resolve;
    });

    const origFindOneAndUpdate = SchedulerLease.findOneAndUpdate.bind(SchedulerLease);
    let stopCalled = false;
    vi.spyOn(SchedulerLease, 'findOneAndUpdate').mockImplementation(
      async (filter, update, options) => {
        const result = await origFindOneAndUpdate(filter, update, options);
        // Count renewals observed strictly after stop() was requested
        if (stopCalled && filter?._id === 'drain_lease' && filter?.leaseToken && result) {
          renewalCountDuringDrain += 1;
          if (renewalCountDuringDrain >= 2) {
            resolveTwoRenewals();
          }
        }
        return result;
      }
    );

    let firstTaskCompleted = false;
    let secondTaskRan = false;

    const schedA = createReconciliationScheduler({
      intervalMs: 50,
      leaseName: 'drain_lease',
      ownerId: 'draining-replica-a',
      leaseMs: 120,
      renewIntervalMs: 30,
      tasks: [
        {
          name: 'drainingTask',
          run: async () => {
            taskEntered();
            await taskGate;
            firstTaskCompleted = true;
            return { drained: true };
          },
        },
        {
          name: 'subsequentTaskAfterStop',
          run: async () => {
            secondTaskRan = true;
            return { shouldNotRun: true };
          },
        },
      ],
    });

    let replicaBTaskRan = false;
    const schedB = createReconciliationScheduler({
      leaseName: 'drain_lease',
      ownerId: 'competing-replica-b',
      leaseMs: 120,
      tasks: [
        {
          name: 'competingTask',
          run: async () => {
            replicaBTaskRan = true;
            return { ok: true };
          },
        },
      ],
    });

    // 1. Start cycle and wait deterministically until drainingTask holds the lease
    schedA.start();
    const runPromise = schedA.triggerRun();
    await taskEnteredPromise;

    const initialLease = await SchedulerLease.findById('drain_lease').lean();
    expect(initialLease.ownerId).toBe('draining-replica-a');
    expect(initialLease.leaseToken).toBeTruthy();

    // 2. Request graceful stop() while drainingTask is still active
    stopCalled = true;
    const stopPromise = schedA.stop();

    // Manual trigger after stop() must NOT start a new cycle
    expect(await schedA.triggerRun()).toEqual({ skipped: 'stopped' });

    // 3. Wait deterministically for at least 2 heartbeat renewals during drain
    //    AND wait past the initial 120ms lease expiry so Replica B would steal it if renewal had stopped
    await twoRenewalsPromise;
    const remainingInitialMs = initialLease.expiresAt.getTime() + 20 - Date.now();
    if (remainingInitialMs > 0) {
      await new Promise((r) => setTimeout(r, remainingInitialMs));
    }
    expect(Date.now()).toBeGreaterThan(initialLease.expiresAt.getTime());

    const leaseDuringDrain = await SchedulerLease.findById('drain_lease').lean();
    expect(leaseDuringDrain.ownerId).toBe('draining-replica-a');
    expect(leaseDuringDrain.leaseToken).toBe(initialLease.leaseToken);
    expect(leaseDuringDrain.renewedAt.getTime()).toBeGreaterThan(
      initialLease.acquiredAt.getTime()
    );
    expect(leaseDuringDrain.expiresAt.getTime()).toBeGreaterThan(
      initialLease.expiresAt.getTime()
    );

    // 4. Competing Replica B MUST NOT acquire the lease while drainingTask is active
    const bResult = await schedB.triggerRun();
    expect(bResult).toEqual({ skipped: 'lease_held' });
    expect(replicaBTaskRan).toBe(false);
    expect(firstTaskCompleted).toBe(false);

    // 5. Release drainingTask -> cycle completes, subsequentTaskAfterStop skipped, lease released
    releaseTask();
    const [cycleSummary] = await Promise.all([runPromise, stopPromise]);

    expect(firstTaskCompleted).toBe(true);
    expect(cycleSummary.drainingTask).toEqual({ drained: true });
    expect(secondTaskRan).toBe(false);
    expect(schedA.getLeaseLostCount()).toBe(0);
    expect(schedA.isStarted()).toBe(false);
    expect(schedA.isRunning()).toBe(false);
    expect(renewalCountDuringDrain).toBeGreaterThanOrEqual(2);

    const leaseAfterDrain = await SchedulerLease.findById('drain_lease').lean();
    expect(leaseAfterDrain.ownerId).toBeNull();
    expect(leaseAfterDrain.leaseToken).toBeNull();
    expect(leaseAfterDrain.expiresAt.getTime()).toBe(0);

    // 6. Replica B can now legitimately acquire the released lease
    const bAfterDrain = await schedB.triggerRun();
    expect(bAfterDrain.competingTask).toEqual({ ok: true });
    expect(replicaBTaskRan).toBe(true);

    // No subsequent cycle can start on stopped schedA
    expect(await schedA.triggerRun()).toEqual({ skipped: 'stopped' });
    await schedB.stop();
  });
});
