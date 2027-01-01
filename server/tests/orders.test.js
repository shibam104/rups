import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { Cart } from '../src/modules/cart/cart.model.js';
import { InventoryTransaction } from '../src/modules/inventory/inventoryTransaction.model.js';
import { StoreSetting } from '../src/modules/settings/storeSetting.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { expireOverdueReservations } from '../src/jobs/expireReservations.job.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

async function createUserAndToken(role, email, phone = '9876543210') {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  const user = await User.create({
    name: `${role} user`,
    email,
    phone,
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

async function seedVariant({ sku = 'ORD-SKU-1', pricePaise = 50000, stock = 10 } = {}) {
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
    name: `Product ${sku}`,
    slug: `prod-${sku.toLowerCase()}`,
    description: 'Order test product',
    categoryId: cat._id,
    brandId: brand._id,
    hasVariants: false,
    isActive: true,
    isArchived: false,
  });
  const variant = await ProductVariant.create({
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
  return { product, variant };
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

describe('Phase 3A — Cart, Checkout, Order & Inventory Reservation Engine', () => {
  it('supports authenticated cart CRUD, merge, live pricing, and denies staff/admin cart access', async () => {
    const customer = await createUserAndToken('customer', 'cust@cart.test');
    const staff = await createUserAndToken('staff', 'staff@cart.test');
    const { variant: v1 } = await seedVariant({ sku: 'CART-1', pricePaise: 30000, stock: 5 });
    const { variant: v2 } = await seedVariant({ sku: 'CART-2', pricePaise: 20000, stock: 3 });

    // Staff denied customer cart
    expect(
      (await request(app).get('/api/v1/cart').set('Authorization', `Bearer ${staff.token}`)).status
    ).toBe(403);

    // Add item
    const addRes = await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ variantId: v1._id.toString(), quantity: 2 });
    expect(addRes.status).toBe(200);
    expect(addRes.body.data.subtotalPaise).toBe(60000);
    expect(addRes.body.data.itemCount).toBe(2);

    // Merge guest items (deduplicates v1, caps at available stock)
    const mergeRes = await request(app)
      .post('/api/v1/cart/merge')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        items: [
          { variantId: v1._id.toString(), quantity: 10 },
          { variantId: v2._id.toString(), quantity: 2 },
        ],
      });
    expect(mergeRes.status).toBe(200);
    expect(mergeRes.body.data.items).toHaveLength(2);
    const mergedV1 = mergeRes.body.data.items.find((i) => i.variantId === v1._id.toString());
    expect(mergedV1.quantity).toBe(5); // capped at available stock

    // Live price update reflects immediately without mutating cart
    await ProductVariant.updateOne({ _id: v1._id }, { $set: { pricePaise: 40000 } });
    const liveCart = await request(app)
      .get('/api/v1/cart')
      .set('Authorization', `Bearer ${customer.token}`);
    expect(liveCart.body.data.subtotalPaise).toBe(5 * 40000 + 2 * 20000);

    // Remove item & clear
    await request(app)
      .delete(`/api/v1/cart/items/${v2._id}`)
      .set('Authorization', `Bearer ${customer.token}`);
    expect(
      (await request(app).get('/api/v1/cart').set('Authorization', `Bearer ${customer.token}`)).body
        .data.items
    ).toHaveLength(1);

    await request(app).delete('/api/v1/cart').set('Authorization', `Bearer ${customer.token}`);
    expect(
      (await request(app).get('/api/v1/cart').set('Authorization', `Bearer ${customer.token}`)).body
        .data.items
    ).toHaveLength(0);
  });

  it('creates authenticated RAZORPAY & PAY_AT_STORE orders with server-side pricing, tax, snapshots, and RESERVE ledger', async () => {
    await StoreSetting.updateOne(
      { _id: 'default' },
      { $set: { taxMode: 'EXCLUSIVE', taxLabel: 'GST', defaultTaxRateBps: 1800 } }
    );

    const customer = await createUserAndToken('customer', 'buyer@ord.test');
    const { variant } = await seedVariant({ sku: 'TAX-1', pricePaise: 10000, stock: 10 });

    // Add to cart then checkout (RAZORPAY)
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ variantId: variant._id.toString(), quantity: 2 });

    const rzpRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ paymentMethod: 'RAZORPAY' });
    expect(rzpRes.status).toBe(201);

    const order = rzpRes.body.data.order;
    expect(order.subtotalPaise).toBe(20000);
    expect(order.taxPaise).toBe(3600); // 18% exclusive
    expect(order.totalPaise).toBe(23600);
    expect(order.taxSnapshot.label).toBe('GST');
    expect(order.orderStatus).toBe('PENDING_PAYMENT');
    expect(order.paymentStatus).toBe('PENDING');
    expect(order.reservationStatus).toBe('RESERVED');
    expect(order.orderNumber).toMatch(/^ORD-\d{8}-00001$/);

    // Cart was cleared automatically
    const cartAfter = await request(app)
      .get('/api/v1/cart')
      .set('Authorization', `Bearer ${customer.token}`);
    expect(cartAfter.body.data.items).toHaveLength(0);

    // Variant reserved + RESERVE ledger written
    const dbVar = await ProductVariant.findById(variant._id).lean();
    expect(dbVar.stockQuantity).toBe(10);
    expect(dbVar.reservedQuantity).toBe(2);
    const ledger = await InventoryTransaction.find({ orderId: order.id }).lean();
    expect(ledger).toHaveLength(1);
    expect(ledger[0].type).toBe('RESERVE');
    expect(ledger[0].reservedDelta).toBe(2);

    // Local Payment record created (CREATED for RAZORPAY — no external call)
    const pay = await Payment.findOne({ orderId: order.id }).lean();
    expect(pay.provider).toBe('RAZORPAY');
    expect(pay.status).toBe('CREATED');
    expect(pay.amountPaise).toBe(23600);

    // PAY_AT_STORE starts CONFIRMED / PENDING / RESERVED
    const storeRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(storeRes.status).toBe(201);
    expect(storeRes.body.data.order.orderStatus).toBe('CONFIRMED');
    expect(storeRes.body.data.order.paymentStatus).toBe('PENDING');
    expect(storeRes.body.data.order.reservationStatus).toBe('RESERVED');
  });

  it('prevents trusting client price/total/status fields and rolls back multi-item insufficient stock', async () => {
    const customer = await createUserAndToken('customer', 'sec@ord.test');
    const { variant: v1 } = await seedVariant({ sku: 'SEC-1', pricePaise: 50000, stock: 5 });
    const { variant: v2 } = await seedVariant({ sku: 'SEC-2', pricePaise: 30000, stock: 1 });

    // Unknown forged price/total fields rejected
    const forged = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        paymentMethod: 'RAZORPAY',
        totalPaise: 100,
        items: [{ variantId: v1._id.toString(), quantity: 1 }],
      });
    expect(forged.status).toBe(422);

    // Multi-item checkout where v1 has stock (5) and v2 does not (need 2, have 1) -> full rollback
    const fail = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [
          { variantId: v1._id.toString(), quantity: 2 },
          { variantId: v2._id.toString(), quantity: 2 },
        ],
      });
    expect(fail.status).toBe(409);
    expect(fail.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect((await ProductVariant.findById(v1._id).lean()).reservedQuantity).toBe(0);
    expect((await ProductVariant.findById(v2._id).lean()).reservedQuantity).toBe(0);
    expect(await Order.countDocuments({})).toBe(0);
  });

  it('prevents overselling under concurrent checkout attempts for the last unit', async () => {
    const c1 = await createUserAndToken('customer', 'race1@ord.test');
    const c2 = await createUserAndToken('customer', 'race2@ord.test');
    const c3 = await createUserAndToken('customer', 'race3@ord.test');
    const { variant } = await seedVariant({ sku: 'LAST-UNIT', pricePaise: 49900, stock: 1 });

    const results = await Promise.all(
      [c1, c2, c3].map((c) =>
        request(app)
          .post('/api/v1/orders')
          .set('Authorization', `Bearer ${c.token}`)
          .send({
            paymentMethod: 'PAY_AT_STORE',
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          })
      )
    );

    const successes = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(2);

    const dbVar = await ProductVariant.findById(variant._id).lean();
    expect(dbVar.stockQuantity).toBe(1);
    expect(dbVar.reservedQuantity).toBe(1);
  });

  it('enforces scoped checkout idempotency and rejects payload mismatch', async () => {
    const c1 = await createUserAndToken('customer', 'idem1@ord.test');
    const c2 = await createUserAndToken('customer', 'idem2@ord.test');
    const { variant } = await seedVariant({ sku: 'IDEM-1', pricePaise: 25000, stock: 10 });

    const payload = {
      paymentMethod: 'PAY_AT_STORE',
      items: [{ variantId: variant._id.toString(), quantity: 2 }],
    };

    // First call creates order
    const first = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .set('Idempotency-Key', 'same-key-123')
      .send(payload);
    expect(first.status).toBe(201);

    // Replay same key + same payload by same customer -> returns original order, no extra reservation
    const replay = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .set('Idempotency-Key', 'same-key-123')
      .send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body.data.idempotentReplay).toBe(true);
    expect(replay.body.data.order.id).toBe(first.body.data.order.id);
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(2);

    // Reuse same key with DIFFERENT payload -> 409 conflict
    const mismatch = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .set('Idempotency-Key', 'same-key-123')
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 3 }],
      });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');

    // Same key used by a DIFFERENT customer succeeds independently (scoped!)
    const otherUser = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c2.token}`)
      .set('Idempotency-Key', 'same-key-123')
      .send(payload);
    expect(otherUser.status).toBe(201);
    expect(otherUser.body.data.order.id).not.toBe(first.body.data.order.id);
  });

  it('supports guest checkout with hashed token anti-enumeration and blocks order-number guessing', async () => {
    const { variant } = await seedVariant({ sku: 'GUEST-1', pricePaise: 35000, stock: 5 });

    const createRes = await request(app)
      .post('/api/v1/orders')
      .send({
        paymentMethod: 'PAY_AT_STORE',
        guest: { name: 'Guest Shopper', email: 'guest@example.com', phone: '9876500000' },
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(createRes.status).toBe(201);
    const { order, guestAccessToken } = createRes.body.data;
    expect(guestAccessToken).toHaveLength(64);

    // Plaintext token is NOT stored in MongoDB
    const dbOrder = await Order.findById(order.id).lean();
    expect(dbOrder.guestAccessTokenHash).toBeTruthy();
    expect(dbOrder.guestAccessTokenHash).not.toBe(guestAccessToken);

    // Valid token in X-Guest-Token header works (token never in query string)
    const ok = await request(app)
      .get(`/api/v1/orders/guest?orderNumber=${order.orderNumber}`)
      .set('X-Guest-Token', guestAccessToken);
    expect(ok.status).toBe(200);
    expect(ok.body.data.orderNumber).toBe(order.orderNumber);

    // Valid token supplied ONLY as ?token=... is rejected by strict query validation
    const queryOnly = await request(app).get(
      `/api/v1/orders/guest?orderNumber=${order.orderNumber}&token=${guestAccessToken}`
    );
    expect(queryOnly.status).toBe(422);

    // Supplying BOTH a valid header and an extra ?token=... query param is rejected
    const headerPlusQuery = await request(app)
      .get(`/api/v1/orders/guest?orderNumber=${order.orderNumber}&token=${guestAccessToken}`)
      .set('X-Guest-Token', guestAccessToken);
    expect(headerPlusQuery.status).toBe(422);

    // Missing or wrong header token returns uniform 404
    expect(
      (await request(app).get(`/api/v1/orders/guest?orderNumber=${order.orderNumber}`)).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/v1/orders/guest?orderNumber=${order.orderNumber}`)
          .set('X-Guest-Token', 'b'.repeat(64))
      ).status
    ).toBe(404);

    // CORS preflight allows X-Guest-Token header from the storefront origin
    const preflight = await request(app)
      .options(`/api/v1/orders/guest?orderNumber=${order.orderNumber}`)
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'X-Guest-Token');
    expect([200, 204]).toContain(preflight.status);
    expect(String(preflight.headers['access-control-allow-headers'] || '').toLowerCase()).toContain(
      'x-guest-token'
    );

    // Guest cancellation using its existing request-body token still works
    const cancelRes = await request(app)
      .post('/api/v1/orders/guest/cancel')
      .send({
        orderNumber: order.orderNumber,
        token: guestAccessToken,
        reason: 'Changed mind',
      });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.orderStatus).toBe('CANCELLED');
  });

  it('enforces fulfillment transitions, PAY_AT_STORE collection commit, COLLECTED terminal invariant, and staff/admin RBAC', async () => {
    const customer = await createUserAndToken('customer', 'flow@ord.test');
    const otherCustomer = await createUserAndToken('customer', 'other@ord.test');
    const staff = await createUserAndToken('staff', 'staff@ord.test');
    const admin = await createUserAndToken('admin', 'admin@ord.test');
    const { variant } = await seedVariant({ sku: 'FLOW-1', pricePaise: 40000, stock: 5 });

    const created = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'PAY_AT_STORE',
          items: [{ variantId: variant._id.toString(), quantity: 2 }],
        })
    ).body.data.order;

    // Cross-customer IDOR blocked
    expect(
      (
        await request(app)
          .get(`/api/v1/orders/${created.id}`)
          .set('Authorization', `Bearer ${otherCustomer.token}`)
      ).status
    ).toBe(404);

    // Staff cannot cancel orders (admin-only)
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/orders/${created.id}/cancel`)
          .set('Authorization', `Bearer ${staff.token}`)
          .send({ reason: 'Staff try' })
      ).status
    ).toBe(403);

    // Staff advances CONFIRMED -> PACKING -> READY_FOR_PICKUP -> COLLECTED (UPI)
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/orders/${created.id}/status`)
          .set('Authorization', `Bearer ${staff.token}`)
          .send({ orderStatus: 'PACKING' })
      ).status
    ).toBe(200);
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/orders/${created.id}/status`)
          .set('Authorization', `Bearer ${staff.token}`)
          .send({ orderStatus: 'READY_FOR_PICKUP' })
      ).status
    ).toBe(200);

    // Collect requires tender method for PAY_AT_STORE
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/orders/${created.id}/collect`)
          .set('Authorization', `Bearer ${staff.token}`)
          .send({})
      ).status
    ).toBe(422);

    const collected = await request(app)
      .post(`/api/v1/admin/orders/${created.id}/collect`)
      .set('Authorization', `Bearer ${staff.token}`)
      .send({ collectedMethod: 'UPI' });
    expect(collected.status).toBe(200);
    expect(collected.body.data.orderStatus).toBe('COLLECTED');
    expect(collected.body.data.paymentStatus).toBe('PAID');
    expect(collected.body.data.reservationStatus).toBe('COMMITTED');

    // Stock committed: physical=3, reserved=0, COMMIT_SALE ledger exists
    const dbVar = await ProductVariant.findById(variant._id).lean();
    expect(dbVar.stockQuantity).toBe(3);
    expect(dbVar.reservedQuantity).toBe(0);
    const ledger = await InventoryTransaction.find({ orderId: created.id }).lean();
    expect(ledger.map((l) => l.type).sort()).toEqual(['COMMIT_SALE', 'RESERVE']);

    // Collected order is HARD TERMINAL — even admin cannot cancel or expire it
    const cancelCollected = await request(app)
      .post(`/api/v1/admin/orders/${created.id}/cancel`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ reason: 'Try cancel collected' });
    expect(cancelCollected.status).toBe(409);
    expect(cancelCollected.body.error.code).toBe('ORDER_ALREADY_COLLECTED');
  });

  it('expires overdue reservations safely under concurrent workers without double-releasing stock', async () => {
    const customer = await createUserAndToken('customer', 'exp@ord.test');
    const { variant } = await seedVariant({ sku: 'EXP-1', pricePaise: 30000, stock: 5 });

    const created = (
      await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          paymentMethod: 'RAZORPAY',
          items: [{ variantId: variant._id.toString(), quantity: 3 }],
        })
    ).body.data.order;

    // Backdate reservationExpiresAt to simulate elapsed TTL
    const past = new Date(Date.now() - 60_000);
    await Order.updateOne({ _id: created.id }, { $set: { reservationExpiresAt: past } });

    // Run two expiry workers concurrently
    const [w1, w2] = await Promise.all([
      expireOverdueReservations({ batchSize: 10 }),
      expireOverdueReservations({ batchSize: 10 }),
    ]);

    expect(w1.expiredCount + w2.expiredCount).toBe(1);

    const dbOrder = await Order.findById(created.id).lean();
    expect(dbOrder.orderStatus).toBe('EXPIRED');
    expect(dbOrder.paymentStatus).toBe('VOID');
    expect(dbOrder.reservationStatus).toBe('EXPIRED');

    const dbVar = await ProductVariant.findById(variant._id).lean();
    expect(dbVar.stockQuantity).toBe(5);
    expect(dbVar.reservedQuantity).toBe(0);

    const expireEntries = await InventoryTransaction.find({
      orderId: created.id,
      type: 'EXPIRE_RELEASE',
    }).lean();
    expect(expireEntries).toHaveLength(1);
    expect(expireEntries[0].reservedDelta).toBe(-3);
  });

  it('recovers guestAccessToken on idempotent retry (and concurrent race) while storing only the hash', async () => {
    const { variant } = await seedVariant({ sku: 'GREC-1', pricePaise: 32000, stock: 10 });

    const payloadA = {
      paymentMethod: 'PAY_AT_STORE',
      guest: { name: 'Guest A', email: 'guesta@example.com', phone: '9876501111' },
      items: [{ variantId: variant._id.toString(), quantity: 1 }],
    };

    // Initial idempotent guest checkout
    const first = await request(app)
      .post('/api/v1/orders')
      .set('Idempotency-Key', 'guest-key-001')
      .send(payloadA);
    expect(first.status).toBe(201);
    const token1 = first.body.data.guestAccessToken;
    const order1 = first.body.data.order;
    expect(token1).toHaveLength(64);

    // MongoDB stores only SHA-256 hash, never plaintext
    const dbOrder = await Order.findById(order1.id).lean();
    expect(dbOrder.guestAccessTokenHash).toBeTruthy();
    expect(dbOrder.guestAccessTokenHash).not.toBe(token1);

    // Repeat identical request -> recovers same order and same usable token
    const replay = await request(app)
      .post('/api/v1/orders')
      .set('Idempotency-Key', 'guest-key-001')
      .send(payloadA);
    expect(replay.status).toBe(200);
    expect(replay.body.data.idempotentReplay).toBe(true);
    expect(replay.body.data.order.id).toBe(order1.id);
    expect(replay.body.data.guestAccessToken).toBe(token1);

    // Recovered token successfully accesses guest order via X-Guest-Token header
    const lookup = await request(app)
      .get(`/api/v1/orders/guest?orderNumber=${order1.orderNumber}`)
      .set('X-Guest-Token', replay.body.data.guestAccessToken);
    expect(lookup.status).toBe(200);
    expect(lookup.body.data.id).toBe(order1.id);

    // Different payload with same key -> 409
    const mismatch = await request(app)
      .post('/api/v1/orders')
      .set('Idempotency-Key', 'guest-key-001')
      .send({
        ...payloadA,
        items: [{ variantId: variant._id.toString(), quantity: 2 }],
      });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');

    // Changed pickupNotes or guest.name with same key -> 409 (Phase 4E.1)
    const notesMismatch = await request(app)
      .post('/api/v1/orders')
      .set('Idempotency-Key', 'guest-key-001')
      .send({
        ...payloadA,
        pickupNotes: 'Changed note',
      });
    expect(notesMismatch.status).toBe(409);
    expect(notesMismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');

    const nameMismatch = await request(app)
      .post('/api/v1/orders')
      .set('Idempotency-Key', 'guest-key-001')
      .send({
        ...payloadA,
        guest: { ...payloadA.guest, name: 'Different Name' },
      });
    expect(nameMismatch.status).toBe(409);
    expect(nameMismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');

    // Identical guest request with pickupNotes + name replays and recovers token
    const payloadWithNotes = {
      paymentMethod: 'PAY_AT_STORE',
      pickupNotes: 'After 5 PM',
      guest: { name: 'Guest Notes', email: 'guestnotes@example.com', phone: '9876504444' },
      items: [{ variantId: variant._id.toString(), quantity: 1 }],
    };
    const notesFirst = await request(app)
      .post('/api/v1/orders')
      .set('Idempotency-Key', 'guest-key-notes')
      .send(payloadWithNotes);
    expect(notesFirst.status).toBe(201);
    const notesReplay = await request(app)
      .post('/api/v1/orders')
      .set('Idempotency-Key', 'guest-key-notes')
      .send(payloadWithNotes);
    expect(notesReplay.status).toBe(200);
    expect(notesReplay.body.data.idempotentReplay).toBe(true);
    expect(notesReplay.body.data.order.id).toBe(notesFirst.body.data.order.id);
    expect(notesReplay.body.data.guestAccessToken).toBe(notesFirst.body.data.guestAccessToken);

    // Different guest scope with the same key gets an independent order + different token
    const guestB = await request(app)
      .post('/api/v1/orders')
      .set('Idempotency-Key', 'guest-key-001')
      .send({
        ...payloadA,
        guest: { name: 'Guest B', email: 'guestb@example.com', phone: '9876502222' },
      });
    expect(guestB.status).toBe(201);
    expect(guestB.body.data.order.id).not.toBe(order1.id);
    expect(guestB.body.data.guestAccessToken).not.toBe(token1);

    // Guest B's token cannot access Guest A's order (uniform 404)
    expect(
      (
        await request(app)
          .get(`/api/v1/orders/guest?orderNumber=${order1.orderNumber}`)
          .set('X-Guest-Token', guestB.body.data.guestAccessToken)
      ).status
    ).toBe(404);

    // Concurrent duplicate guest checkout -> both get same orderId & usable token, only 1 reservation
    const payloadC = {
      paymentMethod: 'PAY_AT_STORE',
      guest: { name: 'Guest C', email: 'guestc@example.com', phone: '9876503333' },
      items: [{ variantId: variant._id.toString(), quantity: 1 }],
    };
    const [r1, r2] = await Promise.all([
      request(app).post('/api/v1/orders').set('Idempotency-Key', 'guest-race-key').send(payloadC),
      request(app).post('/api/v1/orders').set('Idempotency-Key', 'guest-race-key').send(payloadC),
    ]);
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 201]);
    expect(r1.body.data.order.id).toBe(r2.body.data.order.id);
    expect(r1.body.data.guestAccessToken).toBe(r2.body.data.guestAccessToken);
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(4);
  });

  it('preserves concurrent cart updates during checkout instead of erasing newly added items', async () => {
    const customer = await createUserAndToken('customer', 'cartrace@ord.test');
    const { variant: v1 } = await seedVariant({ sku: 'CRACE-1', pricePaise: 20000, stock: 10 });
    const { variant: v2 } = await seedVariant({ sku: 'CRACE-2', pricePaise: 30000, stock: 10 });

    // Customer adds v1 to cart (cartVersion becomes 1)
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ variantId: v1._id.toString(), quantity: 1 });

    // Simulate a concurrent cart update adding v2 AFTER checkout reads the cart snapshot
    // and BEFORE checkout clears the cart inside its transaction.
    const originalUpdateOne = Cart.updateOne.bind(Cart);
    let injected = false;
    vi.spyOn(Cart, 'updateOne').mockImplementation(async (filter, update, options) => {
      if (!injected) {
        injected = true;
        await Cart.findOneAndUpdate(
          { userId: customer.user._id },
          {
            $push: { items: { productId: v2.productId, variantId: v2._id, quantity: 2 } },
            $inc: { cartVersion: 1 },
          }
        );
      }
      return originalUpdateOne(filter, update, options);
    });

    const checkoutRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ paymentMethod: 'PAY_AT_STORE' });
    expect(checkoutRes.status).toBe(201);

    // Order contains only original snapshot item (v1)
    expect(checkoutRes.body.data.order.items).toHaveLength(1);
    expect(checkoutRes.body.data.order.items[0].variantId).toBe(v1._id.toString());

    // Newer cart state (containing v2) was NOT erased!
    const cartAfter = await Cart.findOne({ userId: customer.user._id }).lean();
    expect(cartAfter.items.some((i) => i.variantId.toString() === v2._id.toString())).toBe(true);
    expect(cartAfter.cartVersion).toBe(2);

    // When no concurrent change happens, checkout still clears the cart cleanly
    vi.restoreAllMocks();
    const secondCheckout = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ paymentMethod: 'PAY_AT_STORE' });
    expect(secondCheckout.status).toBe(201);

    const clearedCart = await Cart.findOne({ userId: customer.user._id }).lean();
    expect(clearedCart.items).toHaveLength(0);
  });
});
