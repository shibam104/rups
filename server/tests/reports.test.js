import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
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
import { WebhookEvent } from '../src/modules/payments/webhookEvent.model.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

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
  expect(res.status).toBe(200);
  return { user, token: res.body.data.accessToken };
}

function makeTaxSnapshot(subtotalPaise, taxPaise = 0) {
  return {
    mode: taxPaise > 0 ? 'EXCLUSIVE' : 'NONE',
    label: taxPaise > 0 ? 'GST' : 'Tax',
    rateBps: taxPaise > 0 ? 1800 : 0,
    taxablePaise: subtotalPaise,
    taxPaise,
  };
}

let orderSeq = 0;

async function seedOrderWithPayment({
  items,
  taxPaise = 0,
  paymentMethod = 'RAZORPAY',
  orderStatus = 'CONFIRMED',
  paymentStatus = 'PAID',
  reservationStatus = 'COMMITTED',
  needsManualReview = false,
  createdAt = new Date('2026-12-05T10:00:00.000Z'),
  payment = {},
  customerEmail = 'secret-customer@example.com',
  customerPhone = '9999988888',
  customerName = 'Private Shopper',
}) {
  orderSeq += 1;
  const subtotalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);
  const totalPaise = subtotalPaise + taxPaise;
  const orderId = new mongoose.Types.ObjectId();

  await Order.collection.insertOne({
    _id: orderId,
    orderNumber: `ORD-TEST-${String(orderSeq).padStart(5, '0')}`,
    userId: null,
    isGuestOrder: true,
    customerSnapshot: {
      name: customerName,
      email: customerEmail,
      phone: customerPhone,
    },
    items,
    subtotalPaise,
    taxPaise,
    taxSnapshot: makeTaxSnapshot(subtotalPaise, taxPaise),
    discountPaise: 0,
    totalPaise,
    paymentMethod,
    orderStatus,
    paymentStatus,
    reservationStatus,
    reservationExpiresAt: new Date('2026-12-06T10:00:00.000Z'),
    pickupNotes: null,
    cancelledReason: null,
    cancelledBy: null,
    readyForPickupAt: null,
    collectedAt: orderStatus === 'COLLECTED' ? (payment.capturedAt ?? createdAt) : null,
    completedBy: null,
    needsManualReview,
    createdAt,
    updatedAt: createdAt,
    version: 0,
  });

  if (payment !== null) {
    const paymentDoc = {
      _id: new mongoose.Types.ObjectId(),
      orderId,
      provider: payment.provider ?? (paymentMethod === 'RAZORPAY' ? 'RAZORPAY' : 'STORE'),
      method: payment.method ?? (paymentMethod === 'RAZORPAY' ? 'upi' : 'CASH'),
      amountPaise: payment.amountPaise ?? totalPaise,
      currency: 'INR',
      status: payment.status ?? 'CAPTURED',
      initiationStatus: 'IDLE',
      orphanProviderOrderIds: payment.orphanProviderOrderIds ?? [],
      orphanPaymentDetails: payment.orphanPaymentDetails ?? [],
      refundStatus: payment.refundStatus ?? 'NONE',
      refundProcessedAt: payment.refundProcessedAt ?? null,
      capturedAt: payment.capturedAt === undefined ? createdAt : payment.capturedAt,
      createdAt,
      updatedAt: createdAt,
    };
    if (payment.razorpayPaymentId) paymentDoc.razorpayPaymentId = payment.razorpayPaymentId;
    if (payment.razorpayOrderId) paymentDoc.razorpayOrderId = payment.razorpayOrderId;
    await Payment.collection.insertOne(paymentDoc);
  }

  return { orderId, subtotalPaise, totalPaise };
}

async function seedCatalogItem({
  name,
  sku,
  label = 'Default',
  pricePaise,
  stockQuantity = 10,
  reservedQuantity = 0,
  lowStockThreshold = 5,
  productActive = true,
  productArchived = false,
  variantActive = true,
  variantArchived = false,
  categoryId,
  brandId,
  productId = null,
}) {
  let targetProductId = productId;
  if (!targetProductId) {
    const product = await Product.create({
      name,
      slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${sku.toLowerCase()}`,
      description: 'Test cosmetic item',
      categoryId,
      brandId,
      hasVariants: false,
      optionNames: [],
      images: [],
      isActive: productActive,
      isArchived: productArchived,
    });
    targetProductId = product._id;
  }

  const variant = await ProductVariant.create({
    productId: targetProductId,
    sku,
    label,
    optionValues: {},
    optionKey: sku.toLowerCase(),
    pricePaise,
    stockQuantity,
    reservedQuantity,
    lowStockThreshold,
    isActive: variantActive,
    isArchived: variantArchived,
  });

  return { productId: targetProductId, variant };
}

function snapshotItem({ productId, variantId, sku, name, variantLabel = 'Default', brandName = 'Aura', categoryName = 'Lips', unitPricePaise, quantity }) {
  return {
    productId,
    variantId,
    sku,
    name,
    variantLabel,
    optionValues: {},
    brandName,
    categoryName,
    imageUrl: null,
    unitPricePaise,
    quantity,
    lineTotalPaise: unitPricePaise * quantity,
  };
}

describe('Admin Reports API (Phase 5B)', () => {
  beforeAll(async () => {
    await startTestDB();
    app = createApp();
  });

  beforeEach(async () => {
    orderSeq = 0;
    await clearTestDB();
  });

  afterAll(async () => {
    await stopTestDB();
  });

  it('enforces Admin-only authorization across all 4 reporting endpoints', async () => {
    const { token: staffToken } = await createUserAndToken('staff', 'staff@shop.test');
    const { token: customerToken } = await createUserAndToken('customer', 'cust@shop.test');
    const { token: adminToken } = await createUserAndToken('admin', 'admin@shop.test');

    const paths = [
      '/api/v1/admin/reports/summary',
      '/api/v1/admin/reports/sales',
      '/api/v1/admin/reports/top-products',
      '/api/v1/admin/reports/payment-breakdown',
    ];

    for (const path of paths) {
      const unauth = await request(app).get(path);
      expect(unauth.status).toBe(401);

      const asCustomer = await request(app)
        .get(path)
        .set('Authorization', `Bearer ${customerToken}`);
      expect(asCustomer.status).toBe(403);

      const asStaff = await request(app)
        .get(path)
        .set('Authorization', `Bearer ${staffToken}`);
      expect(asStaff.status).toBe(403);

      const asAdmin = await request(app)
        .get(path)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(asAdmin.status).toBe(200);
      expect(asAdmin.body.success).toBe(true);
    }
  });

  it('validates date ranges, calendar dates, grouping, limits, and strict query keys', async () => {
    const { token: adminToken } = await createUserAndToken('admin', 'admin@shop.test');
    const auth = { Authorization: `Bearer ${adminToken}` };

    const cases = [
      '/api/v1/admin/reports/summary?from=2026-02-31&to=2026-03-01',
      '/api/v1/admin/reports/summary?from=2026-12-10&to=2026-12-01',
      '/api/v1/admin/reports/summary?from=2025-01-01&to=2026-01-10',
      '/api/v1/admin/reports/summary?from=2026-12-01&to=2026-12-02&extra=1',
      '/api/v1/admin/reports/summary?from=12-01-2026',
      '/api/v1/admin/reports/sales?groupBy=year',
      '/api/v1/admin/reports/sales?groupBy=day&from=2025-01-01&to=2026-01-03',
      '/api/v1/admin/reports/sales?groupBy=month&from=2023-01-01&to=2026-02-01',
      '/api/v1/admin/reports/top-products?limit=0',
      '/api/v1/admin/reports/top-products?limit=51',
      '/api/v1/admin/reports/top-products?sortBy=margin',
      '/api/v1/admin/reports/payment-breakdown?unknown=true',
    ];

    for (const url of cases) {
      const res = await request(app).get(url).set(auth);
      expect(res.status, `Expected 422 for ${url}`).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }

    // Valid monthly span > 366 days and <= 1096 days passes
    const validMonthly = await request(app)
      .get('/api/v1/admin/reports/sales?groupBy=month&from=2025-01-01&to=2026-12-31')
      .set(auth);
    expect(validMonthly.status).toBe(200);
    expect(validMonthly.body.data.series).toHaveLength(24);
    expect(validMonthly.body.data.dateRange.timezone).toBe('UTC');
  });

  it('returns clean empty datasets with zero-filled buckets and all 4 payment methods', async () => {
    const { token: adminToken } = await createUserAndToken('admin', 'admin@shop.test');
    const auth = { Authorization: `Bearer ${adminToken}` };
    const qs = '?from=2026-12-01&to=2026-12-03';

    const [summaryRes, salesRes, topRes, breakdownRes] = await Promise.all([
      request(app).get(`/api/v1/admin/reports/summary${qs}`).set(auth),
      request(app).get(`/api/v1/admin/reports/sales${qs}&groupBy=day`).set(auth),
      request(app).get(`/api/v1/admin/reports/top-products${qs}`).set(auth),
      request(app).get(`/api/v1/admin/reports/payment-breakdown${qs}`).set(auth),
    ]);

    expect(summaryRes.body.data).toMatchObject({
      dateRange: { from: '2026-12-01', to: '2026-12-03', timezone: 'UTC' },
      revenuePaise: 0,
      grossCapturedPaise: 0,
      refundedPaise: 0,
      refundedOrdersCount: 0,
      totalOrders: 0,
      paidOrdersCount: 0,
      pendingPickups: 0,
      pendingPickupsBreakdown: { confirmed: 0, packing: 0, readyForPickup: 0 },
      lowStockCount: 0,
      needsManualReviewCount: 0,
      refundPendingCount: 0,
      refundPendingPaise: 0,
      orphanRefundPendingCount: 0,
      orphanRefundPendingPaise: 0,
    });

    expect(salesRes.body.data.series).toEqual([
      { bucket: '2026-12-01', revenuePaise: 0, grossCapturedPaise: 0, refundedPaise: 0, orderCount: 0 },
      { bucket: '2026-12-02', revenuePaise: 0, grossCapturedPaise: 0, refundedPaise: 0, orderCount: 0 },
      { bucket: '2026-12-03', revenuePaise: 0, grossCapturedPaise: 0, refundedPaise: 0, orderCount: 0 },
    ]);
    expect(salesRes.body.data.totals).toEqual({
      revenuePaise: 0,
      grossCapturedPaise: 0,
      refundedPaise: 0,
      orderCount: 0,
    });

    expect(topRes.body.data.items).toEqual([]);
    expect(topRes.body.data.revenueBasis).toBe('PRE_TAX_ITEM_LINE_TOTAL');

    expect(breakdownRes.body.data).toMatchObject({
      totalRevenuePaise: 0,
      totalOrderCount: 0,
      items: [
        { method: 'RAZORPAY', revenuePaise: 0, orderCount: 0, shareBps: 0 },
        { method: 'CASH', revenuePaise: 0, orderCount: 0, shareBps: 0 },
        { method: 'UPI', revenuePaise: 0, orderCount: 0, shareBps: 0 },
        { method: 'CARD', revenuePaise: 0, orderCount: 0, shareBps: 0 },
      ],
    });
  });

  it('aggregates recognized revenue, excludes unfulfilled/refunded/late-expired/orphan orders, prevents double counting, respects UTC boundaries, and leaks no PII', async () => {
    const { token: adminToken } = await createUserAndToken('admin', 'admin@shop.test');
    const auth = { Authorization: `Bearer ${adminToken}` };

    const category = await Category.create({ name: 'Lips', slug: 'lips', isActive: true });
    const brand = await Brand.create({ name: 'Aura', slug: 'aura', isActive: true });

    const prodA = await seedCatalogItem({
      name: 'Velvet Lipstick',
      sku: 'LPK-01',
      label: 'Ruby',
      pricePaise: 50000,
      stockQuantity: 4, // low stock (4 <= 5)
      reservedQuantity: 1, // available = 3
      lowStockThreshold: 5,
      categoryId: category._id,
      brandId: brand._id,
    });
    const prodAVar2 = await seedCatalogItem({
      name: 'Velvet Lipstick',
      sku: 'LPK-02',
      label: 'Rose',
      pricePaise: 60000,
      stockQuantity: 12,
      reservedQuantity: 0,
      lowStockThreshold: 3,
      categoryId: category._id,
      brandId: brand._id,
      productId: prodA.productId,
    });
    const prodB = await seedCatalogItem({
      name: 'Glow Serum',
      sku: 'SRM-01',
      pricePaise: 100000,
      stockQuantity: 20,
      reservedQuantity: 0,
      lowStockThreshold: 5,
      categoryId: category._id,
      brandId: brand._id,
    });
    // Inactive product low stock must NOT be counted
    await seedCatalogItem({
      name: 'Archived Balm',
      sku: 'BLM-01',
      pricePaise: 25000,
      stockQuantity: 0,
      reservedQuantity: 0,
      lowStockThreshold: 5,
      productActive: false,
      categoryId: category._id,
      brandId: brand._id,
    });

    // 1. Outside range before start (Nov 30 23:59:59.999Z) — must be excluded
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 100000, quantity: 1 })],
      createdAt: new Date('2026-11-30T23:59:59.999Z'),
      orderStatus: 'COLLECTED',
      payment: { provider: 'RAZORPAY', method: 'card', razorpayPaymentId: 'pay_before' },
    });

    // 2. Inside exact UTC start (Dec 1 00:00:00.000Z) — Razorpay UPI (must bucket as RAZORPAY, NOT store UPI)
    const rzpOrder = await seedOrderWithPayment({
      items: [
        snapshotItem({ productId: prodA.productId, variantId: prodA.variant._id, sku: 'LPK-01', name: 'Velvet Lipstick', variantLabel: 'Ruby', unitPricePaise: 50000, quantity: 2 }),
        snapshotItem({ productId: prodA.productId, variantId: prodAVar2.variant._id, sku: 'LPK-02', name: 'Velvet Lipstick', variantLabel: 'Rose', unitPricePaise: 60000, quantity: 1 }),
      ],
      taxPaise: 18000,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      orderStatus: 'CONFIRMED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      payment: {
        provider: 'RAZORPAY',
        method: 'upi',
        razorpayPaymentId: 'pay_rzp_1',
        razorpayOrderId: 'order_rzp_1',
        capturedAt: new Date('2026-12-01T00:00:00.000Z'),
        // Embed an orphan duplicate captured payment (must NOT inflate sales or double-count)
        orphanProviderOrderIds: ['order_orphan_1'],
        orphanPaymentDetails: [
          {
            razorpayOrderId: 'order_orphan_1',
            razorpayPaymentId: 'pay_orphan_1',
            amountPaise: 178000,
            currency: 'INR',
            method: 'upi',
            status: 'captured',
            refundStatus: 'PENDING_REVIEW',
            capturedAt: new Date('2026-12-01T01:00:00.000Z'),
            recordedAt: new Date('2026-12-01T01:00:00.000Z'),
          },
        ],
      },
    });
    // Add failed payment attempt & defensive duplicate captured doc for same order + webhook events
    await Payment.collection.insertMany([
      {
        _id: new mongoose.Types.ObjectId(),
        orderId: rzpOrder.orderId,
        provider: 'RAZORPAY',
        method: 'card',
        amountPaise: rzpOrder.totalPaise,
        currency: 'INR',
        status: 'FAILED',
        capturedAt: null,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        orderId: rzpOrder.orderId,
        provider: 'RAZORPAY',
        method: 'upi',
        amountPaise: rzpOrder.totalPaise,
        currency: 'INR',
        status: 'CAPTURED',
        capturedAt: new Date('2026-12-01T00:05:00.000Z'),
        createdAt: new Date('2026-12-01T00:05:00.000Z'),
        updatedAt: new Date('2026-12-01T00:05:00.000Z'),
      },
    ]);
    await WebhookEvent.create({
      provider: 'RAZORPAY',
      eventId: 'evt_dup_1',
      eventType: 'payment.captured',
      processingStatus: 'PROCESSED',
      payloadSummary: {},
    });

    // 3. In-store CASH collected on Dec 2 (50000 paise)
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 50000, quantity: 1 })],
      paymentMethod: 'PAY_AT_STORE',
      orderStatus: 'COLLECTED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      createdAt: new Date('2026-12-02T05:00:00.000Z'),
      payment: { provider: 'STORE', method: 'CASH', status: 'CAPTURED', capturedAt: new Date('2026-12-02T12:00:00.000Z') },
    });

    // 4. In-store UPI collected on Dec 2 (100000 paise)
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 100000, quantity: 1 })],
      paymentMethod: 'PAY_AT_STORE',
      orderStatus: 'COLLECTED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      createdAt: new Date('2026-12-02T08:00:00.000Z'),
      payment: { provider: 'STORE', method: 'UPI', status: 'CAPTURED', capturedAt: new Date('2026-12-02T14:00:00.000Z') },
    });

    // 5. In-store CARD collected on exact UTC end (Dec 3 23:59:59.999Z) — 40000 paise
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 40000, quantity: 1 })],
      paymentMethod: 'PAY_AT_STORE',
      orderStatus: 'COLLECTED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      createdAt: new Date('2026-12-03T23:59:59.999Z'),
      payment: { provider: 'STORE', method: 'CARD', status: 'CAPTURED', capturedAt: new Date('2026-12-03T23:59:59.999Z') },
    });

    // 6. Paid order later cancelled and FULLY REFUNDED on Dec 3 (captured Dec 1)
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 70000, quantity: 1 })],
      paymentMethod: 'RAZORPAY',
      orderStatus: 'CANCELLED',
      paymentStatus: 'REFUNDED',
      reservationStatus: 'COMMITTED',
      createdAt: new Date('2026-12-01T09:00:00.000Z'),
      payment: {
        provider: 'RAZORPAY',
        method: 'card',
        status: 'REFUNDED',
        refundStatus: 'PROCESSED',
        razorpayPaymentId: 'pay_refunded_1',
        capturedAt: new Date('2026-12-01T09:00:00.000Z'),
        refundProcessedAt: new Date('2026-12-03T10:00:00.000Z'),
      },
    });

    // 7. Paid order cancelled awaiting refund (REFUND_PENDING) — COMMITTED
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 30000, quantity: 1 })],
      paymentMethod: 'RAZORPAY',
      orderStatus: 'CANCELLED',
      paymentStatus: 'REFUND_PENDING',
      reservationStatus: 'COMMITTED',
      needsManualReview: true,
      createdAt: new Date('2026-12-02T09:00:00.000Z'),
      payment: {
        provider: 'RAZORPAY',
        method: 'netbanking',
        status: 'CAPTURED',
        refundStatus: 'PROCESSING',
        razorpayPaymentId: 'pay_refpend_1',
        capturedAt: new Date('2026-12-02T09:00:00.000Z'),
      },
    });

    // 8. Late payment on out-of-stock EXPIRED order — REFUND_PENDING, NOT COMMITTED
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 25000, quantity: 1 })],
      paymentMethod: 'RAZORPAY',
      orderStatus: 'EXPIRED',
      paymentStatus: 'REFUND_PENDING',
      reservationStatus: 'EXPIRED',
      needsManualReview: true,
      createdAt: new Date('2026-12-02T10:00:00.000Z'),
      payment: {
        provider: 'RAZORPAY',
        method: 'upi',
        status: 'CAPTURED',
        razorpayPaymentId: 'pay_late_expired',
        capturedAt: new Date('2026-12-02T10:30:00.000Z'),
      },
    });

    // 9. Unpaid Pay-at-Store READY_FOR_PICKUP (counts as pending pickup, NOT revenue)
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 90000, quantity: 1 })],
      paymentMethod: 'PAY_AT_STORE',
      orderStatus: 'READY_FOR_PICKUP',
      paymentStatus: 'PENDING',
      reservationStatus: 'RESERVED',
      createdAt: new Date('2026-12-02T11:00:00.000Z'),
      payment: { provider: 'STORE', method: 'PENDING_STORE', status: 'PENDING', capturedAt: null },
    });

    // 10. Unpaid PENDING_PAYMENT Razorpay + PACKING/CANCELLED/EXPIRED orders
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 45000, quantity: 1 })],
      paymentMethod: 'RAZORPAY',
      orderStatus: 'PENDING_PAYMENT',
      paymentStatus: 'PENDING',
      reservationStatus: 'RESERVED',
      createdAt: new Date('2026-12-02T12:00:00.000Z'),
      payment: { provider: 'RAZORPAY', method: 'ONLINE', status: 'CREATED', capturedAt: null },
    });
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 35000, quantity: 1 })],
      paymentMethod: 'PAY_AT_STORE',
      orderStatus: 'CANCELLED',
      paymentStatus: 'VOID',
      reservationStatus: 'RELEASED',
      createdAt: new Date('2026-12-02T13:00:00.000Z'),
      payment: null,
    });
    // 11. Outside range after end (Dec 4 00:00:00.000Z) — must be excluded
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: prodB.productId, variantId: prodB.variant._id, sku: 'SRM-01', name: 'Glow Serum', unitPricePaise: 80000, quantity: 1 })],
      paymentMethod: 'PAY_AT_STORE',
      orderStatus: 'COLLECTED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      createdAt: new Date('2026-12-04T00:00:00.000Z'),
      payment: { provider: 'STORE', method: 'CASH', status: 'CAPTURED', capturedAt: new Date('2026-12-04T00:00:00.000Z') },
    });

    // Mutate live product name & price AFTER orders to verify snapshot immutability
    await Product.updateOne({ _id: prodA.productId }, { $set: { name: 'RENAMED PRODUCT', isArchived: true, isActive: false } });
    await ProductVariant.updateOne({ _id: prodA.variant._id }, { $set: { pricePaise: 999999 } });

    const qs = '?from=2026-12-01&to=2026-12-03';
    const [summaryRes, salesRes, topRevRes, topQtyRes, breakdownRes] = await Promise.all([
      request(app).get(`/api/v1/admin/reports/summary${qs}`).set(auth),
      request(app).get(`/api/v1/admin/reports/sales${qs}&groupBy=day`).set(auth),
      request(app).get(`/api/v1/admin/reports/top-products${qs}&sortBy=revenue&limit=5`).set(auth),
      request(app).get(`/api/v1/admin/reports/top-products${qs}&sortBy=quantity&limit=1`).set(auth),
      request(app).get(`/api/v1/admin/reports/payment-breakdown${qs}`).set(auth),
    ]);

    // Recognized orders inside Dec 1..3: #2 (178000), #3 (50000), #4 (100000), #5 (40000) => 368000
    // Gross captured (COMMITTED): 368000 + #6 (70000) + #7 (30000) = 468000 (excludes #8 EXPIRED & orphan)
    // Refunded (processed in range): #6 (70000)
    // Refund pending (current): #7 (30000) + #8 (25000) = 55000
    // Low stock: prodA was archived right above, so active low-stock count is 0
    expect(summaryRes.body.data).toMatchObject({
      revenuePaise: 368000,
      grossCapturedPaise: 468000,
      refundedPaise: 70000,
      refundedOrdersCount: 1,
      totalOrders: 10, // all 10 orders created inside Dec 1..3 (including unpaid/cancelled/expired/refunded)
      paidOrdersCount: 4,
      pendingPickups: 2, // #2 CONFIRMED + #9 READY_FOR_PICKUP
      pendingPickupsBreakdown: { confirmed: 1, packing: 0, readyForPickup: 1 },
      lowStockCount: 0,
      needsManualReviewCount: 2, // #7 + #8
      refundPendingCount: 2,
      refundPendingPaise: 55000,
      orphanRefundPendingCount: 1,
      orphanRefundPendingPaise: 178000,
    });

    // Time-series matches summary to the exact paisa
    expect(salesRes.body.data.totals).toEqual({
      revenuePaise: 368000,
      grossCapturedPaise: 468000,
      refundedPaise: 70000,
      orderCount: 4,
    });
    expect(salesRes.body.data.series).toEqual([
      { bucket: '2026-12-01', revenuePaise: 178000, grossCapturedPaise: 248000, refundedPaise: 0, orderCount: 1 },
      { bucket: '2026-12-02', revenuePaise: 150000, grossCapturedPaise: 180000, refundedPaise: 0, orderCount: 2 },
      { bucket: '2026-12-03', revenuePaise: 40000, grossCapturedPaise: 40000, refundedPaise: 70000, orderCount: 1 },
    ]);

    // Top products use immutable snapshot names/prices (NOT 'RENAMED PRODUCT' or 999999)
    // Order #2 had 2x 50000 + 1x 60000 = 3 qty, 160000 pre-tax, orderCount = 1 (not 2!)
    // Orders #3,#4,#5 had Glow Serum: 3 qty, 50000 + 100000 + 40000 = 190000 pre-tax, orderCount = 3
    expect(topRevRes.body.data.items).toEqual([
      {
        productId: prodB.productId.toString(),
        name: 'Glow Serum',
        brandName: 'Aura',
        categoryName: 'Lips',
        imageUrl: null,
        quantitySold: 3,
        revenuePaise: 190000,
        orderCount: 3,
      },
      {
        productId: prodA.productId.toString(),
        name: 'Velvet Lipstick',
        brandName: 'Aura',
        categoryName: 'Lips',
        imageUrl: null,
        quantitySold: 3,
        revenuePaise: 160000,
        orderCount: 1,
      },
    ]);
    expect(topQtyRes.body.data.items).toHaveLength(1);
    expect(topQtyRes.body.data.items[0].quantitySold).toBe(3);

    // Payment breakdown matches summary and keeps Razorpay UPI separate from store UPI
    expect(breakdownRes.body.data.totalRevenuePaise).toBe(368000);
    expect(breakdownRes.body.data.totalOrderCount).toBe(4);
    expect(breakdownRes.body.data.items).toEqual([
      { method: 'RAZORPAY', revenuePaise: 178000, orderCount: 1, shareBps: Math.round((178000 / 368000) * 10000) },
      { method: 'CASH', revenuePaise: 50000, orderCount: 1, shareBps: Math.round((50000 / 368000) * 10000) },
      { method: 'UPI', revenuePaise: 100000, orderCount: 1, shareBps: Math.round((100000 / 368000) * 10000) },
      { method: 'CARD', revenuePaise: 40000, orderCount: 1, shareBps: Math.round((40000 / 368000) * 10000) },
    ]);

    // Verify zero PII leaks in any reporting response
    for (const res of [summaryRes, salesRes, topRevRes, breakdownRes]) {
      const text = JSON.stringify(res.body);
      expect(text).not.toContain('secret-customer@example.com');
      expect(text).not.toContain('9999988888');
      expect(text).not.toContain('Private Shopper');
      expect(text).not.toContain('ORD-TEST-');
    }
  });

  it('counts active low-stock variants accurately using availableQuantity = stockQuantity - reservedQuantity', async () => {
    const { token: adminToken } = await createUserAndToken('admin', 'admin@shop.test');
    const category = await Category.create({ name: 'Skincare', slug: 'skincare', isActive: true });
    const brand = await Brand.create({ name: 'Glow', slug: 'glow', isActive: true });

    // Low stock because reserved pushes available to 2 <= 5
    await seedCatalogItem({
      name: 'Day Cream',
      sku: 'DC-01',
      pricePaise: 40000,
      stockQuantity: 10,
      reservedQuantity: 8,
      lowStockThreshold: 5,
      categoryId: category._id,
      brandId: brand._id,
    });
    // Not low stock (available 6 > 5)
    await seedCatalogItem({
      name: 'Night Cream',
      sku: 'NC-01',
      pricePaise: 45000,
      stockQuantity: 10,
      reservedQuantity: 4,
      lowStockThreshold: 5,
      categoryId: category._id,
      brandId: brand._id,
    });
    // Inactive variant (ignored)
    await seedCatalogItem({
      name: 'Mask',
      sku: 'MSK-01',
      pricePaise: 30000,
      stockQuantity: 0,
      reservedQuantity: 0,
      lowStockThreshold: 5,
      variantActive: false,
      categoryId: category._id,
      brandId: brand._id,
    });

    const res = await request(app)
      .get('/api/v1/admin/reports/summary?from=2026-12-01&to=2026-12-05')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.lowStockCount).toBe(1);
  });

  it('groups monthly sales accurately across year boundaries with zero-filling', async () => {
    const { token: adminToken } = await createUserAndToken('admin', 'admin@shop.test');
    const category = await Category.create({ name: 'Eyes', slug: 'eyes', isActive: true });
    const brand = await Brand.create({ name: 'Lash', slug: 'lash', isActive: true });
    const item = await seedCatalogItem({
      name: 'Mascara',
      sku: 'MSC-01',
      pricePaise: 30000,
      categoryId: category._id,
      brandId: brand._id,
    });

    await seedOrderWithPayment({
      items: [snapshotItem({ productId: item.productId, variantId: item.variant._id, sku: 'MSC-01', name: 'Mascara', unitPricePaise: 30000, quantity: 2 })],
      paymentMethod: 'PAY_AT_STORE',
      orderStatus: 'COLLECTED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      createdAt: new Date('2025-11-15T10:00:00.000Z'),
      payment: { provider: 'STORE', method: 'CASH', status: 'CAPTURED', capturedAt: new Date('2025-11-15T12:00:00.000Z') },
    });
    await seedOrderWithPayment({
      items: [snapshotItem({ productId: item.productId, variantId: item.variant._id, sku: 'MSC-01', name: 'Mascara', unitPricePaise: 30000, quantity: 1 })],
      paymentMethod: 'RAZORPAY',
      orderStatus: 'CONFIRMED',
      paymentStatus: 'PAID',
      reservationStatus: 'COMMITTED',
      createdAt: new Date('2026-01-05T10:00:00.000Z'),
      payment: { provider: 'RAZORPAY', method: 'card', razorpayPaymentId: 'pay_jan', capturedAt: new Date('2026-01-05T10:00:00.000Z') },
    });

    const res = await request(app)
      .get('/api/v1/admin/reports/sales?from=2025-11-01&to=2026-01-31&groupBy=month')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.series).toEqual([
      { bucket: '2025-11', revenuePaise: 60000, grossCapturedPaise: 60000, refundedPaise: 0, orderCount: 1 },
      { bucket: '2025-12', revenuePaise: 0, grossCapturedPaise: 0, refundedPaise: 0, orderCount: 0 },
      { bucket: '2026-01', revenuePaise: 30000, grossCapturedPaise: 30000, refundedPaise: 0, orderCount: 1 },
    ]);
    expect(res.body.data.totals).toEqual({
      revenuePaise: 90000,
      grossCapturedPaise: 90000,
      refundedPaise: 0,
      orderCount: 2,
    });
  });
});
