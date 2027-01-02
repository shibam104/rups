import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { StoreSetting } from '../src/modules/settings/storeSetting.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { createOrder } from '../src/modules/orders/order.service.js';
import { Payment } from '../src/modules/payments/payment.model.js';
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

async function seedVariant(sku = 'CAP-SKU-1', stock = 50) {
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
    description: 'Pickup cap test product',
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
    pricePaise: 25000,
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

afterAll(async () => {
  await stopTestDB();
});

describe('SEC-001 — Pay-at-Store pickup reservation caps & concurrency safety', () => {
  it('enforces maxActiveCustomerPickupOrders separately from guest cap, excludes inactive/online orders, and keeps legacy settings compatible', async () => {
    const admin = await createUserAndToken('admin', 'cap-admin@test.com');
    const c1 = await createUserAndToken('customer', 'c1@cap.test', '9111111111');
    const c2 = await createUserAndToken('customer', 'c2@cap.test', '9222222222');
    const variant = await seedVariant('CAP-REG', 50);

    // Simulate a legacy store_settings document missing maxActiveCustomerPickupOrders
    await StoreSetting.updateOne(
      { _id: 'default' },
      { $unset: { maxActiveCustomerPickupOrders: '' }, $set: { maxActiveGuestPickupOrders: 1 } }
    );

    const settingsGet = await request(app)
      .get('/api/v1/admin/settings')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(settingsGet.status).toBe(200);
    expect(settingsGet.body.data.maxActiveGuestPickupOrders).toBe(1);
    expect(settingsGet.body.data.maxActiveCustomerPickupOrders).toBe(2); // fallback default

    // Admin updates ONLY customer cap to 2 while guest cap stays 1
    const patchRes = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ maxActiveCustomerPickupOrders: 2 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.maxActiveGuestPickupOrders).toBe(1);
    expect(patchRes.body.data.maxActiveCustomerPickupOrders).toBe(2);

    // c1 places 2 PAY_AT_STORE orders -> succeeds (1st with idempotency key for replay test)
    const o1 = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .set('Idempotency-Key', 'cust-cap-replay-1')
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(o1.status).toBe(201);

    const o2 = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(o2.status).toBe(201);

    // Boundary: 3rd PAY_AT_STORE order for c1 MUST fail 429 without reserving stock
    const o3 = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(o3.status).toBe(429);
    expect(o3.body.error.code).toBe('CUSTOMER_PICKUP_LIMIT_REACHED');
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(2);

    // Idempotent replay of o1 while at cap MUST still succeed (200)
    const replay = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .set('Idempotency-Key', 'cust-cap-replay-1')
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(replay.status).toBe(200);
    expect(replay.body.data.idempotentReplay).toBe(true);
    expect(replay.body.data.order.id).toBe(o1.body.data.order.id);

    // RAZORPAY online orders do NOT consume the PAY_AT_STORE cap
    const online = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .send({
        paymentMethod: 'RAZORPAY',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(online.status).toBe(201);

    // Another registered customer (c2) has an independent cap
    const c2Order = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c2.token}`)
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(c2Order.status).toBe(201);

    // Guest sharing c1's email/phone is governed by guest cap (1), independent of customer cap (service-level)
    const g1 = await createOrder(
      {
        paymentMethod: 'PAY_AT_STORE',
        guest: { name: 'Guest Same Email', email: 'c1@cap.test', phone: '9111111111' },
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      },
      null,
      null
    );
    expect(g1.order.id).toBeTruthy();
    await expect(
      createOrder(
        {
          paymentMethod: 'PAY_AT_STORE',
          guest: { name: 'Guest Same Email', email: 'c1@cap.test', phone: '9111111111' },
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        },
        null,
        null
      )
    ).rejects.toMatchObject({ statusCode: 429, code: 'GUEST_PICKUP_LIMIT_REACHED' });

    // Cancel o1, mark o2 EXPIRED -> both free capacity; COLLECTED order also does not consume cap
    const cancelO1 = await request(app)
      .post(`/api/v1/orders/${o1.body.data.order.id}/cancel`)
      .set('Authorization', `Bearer ${c1.token}`)
      .send({ reason: 'Changed mind' });
    expect(cancelO1.status).toBe(200);

    await Order.updateOne(
      { _id: o2.body.data.order.id },
      { $set: { orderStatus: 'EXPIRED', paymentStatus: 'VOID', reservationStatus: 'EXPIRED' } }
    );

    const o4 = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(o4.status).toBe(201);

    await Order.updateOne(
      { _id: o4.body.data.order.id },
      {
        $set: {
          orderStatus: 'COLLECTED',
          paymentStatus: 'PAID',
          reservationStatus: 'COMMITTED',
          collectedAt: new Date(),
        },
      }
    );

    const o5 = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${c1.token}`)
      .send({
        paymentMethod: 'PAY_AT_STORE',
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      });
    expect(o5.status).toBe(201);
  });

  it('prevents concurrent registered-customer PAY_AT_STORE checkouts from bypassing the cap', async () => {
    const customer = await createUserAndToken('customer', 'race-cust@cap.test', '9333333333');
    const variant = await seedVariant('CAP-RACE-REG', 50);

    const responses = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        request(app)
          .post('/api/v1/orders')
          .set('Authorization', `Bearer ${customer.token}`)
          .set('Idempotency-Key', `race-reg-key-${i}`)
          .send({
            paymentMethod: 'PAY_AT_STORE',
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          })
      )
    );

    const created = responses.filter((r) => r.status === 201);
    const capped = responses.filter(
      (r) => r.status === 429 && r.body.error.code === 'CUSTOMER_PICKUP_LIMIT_REACHED'
    );
    expect(created).toHaveLength(2);
    expect(capped).toHaveLength(3);

    expect(
      await Order.countDocuments({
        userId: customer.user._id,
        paymentMethod: 'PAY_AT_STORE',
        orderStatus: { $in: ['CONFIRMED', 'PACKING', 'READY_FOR_PICKUP'] },
      })
    ).toBe(2);
    expect(await Payment.countDocuments({ provider: 'STORE' })).toBe(2);
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(2);
  });

  it('prevents concurrent guest PAY_AT_STORE checkouts (same email+phone and same phone-only) from bypassing the cap', async () => {
    const variant = await seedVariant('CAP-RACE-GUEST', 50);

    // 5 concurrent checkouts for a brand-new guest contact (tests pre-ensure + WriteConflict lock)
    const sameContactResponses = await Promise.allSettled(
      [1, 2, 3, 4, 5].map((i) =>
        createOrder(
          {
            paymentMethod: 'PAY_AT_STORE',
            guest: { name: 'Guest Race', email: 'guest-race@cap.test', phone: '9444444444' },
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          },
          null,
          `race-guest-same-${i}`
        )
      )
    );

    expect(sameContactResponses.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(
      sameContactResponses.filter(
        (r) =>
          r.status === 'rejected' &&
          r.reason?.statusCode === 429 &&
          r.reason?.code === 'GUEST_PICKUP_LIMIT_REACHED'
      )
    ).toHaveLength(3);
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(2);

    // 5 concurrent checkouts sharing ONLY phone (different emails)
    const samePhoneResponses = await Promise.allSettled(
      [1, 2, 3, 4, 5].map((i) =>
        createOrder(
          {
            paymentMethod: 'PAY_AT_STORE',
            guest: {
              name: `Guest Phone ${i}`,
              email: `phone-race-${i}@cap.test`,
              phone: '9555555555',
            },
            items: [{ variantId: variant._id.toString(), quantity: 1 }],
          },
          null,
          `race-guest-phone-${i}`
        )
      )
    );

    expect(samePhoneResponses.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(
      samePhoneResponses.filter(
        (r) =>
          r.status === 'rejected' &&
          r.reason?.statusCode === 429 &&
          r.reason?.code === 'GUEST_PICKUP_LIMIT_REACHED'
      )
    ).toHaveLength(3);
    expect((await ProductVariant.findById(variant._id).lean()).reservedQuantity).toBe(4);
  });

  it('excludes cancelled, expired, and collected guest orders from the guest pickup cap', async () => {
    const variant = await seedVariant('CAP-GUEST-INACTIVE', 20);
    const guest = { name: 'Guest Cycle', email: 'cycle@cap.test', phone: '9666666666' };

    const g1 = await createOrder(
      {
        paymentMethod: 'PAY_AT_STORE',
        guest,
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      },
      null,
      null
    );
    const g2 = await createOrder(
      {
        paymentMethod: 'PAY_AT_STORE',
        guest,
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      },
      null,
      null
    );
    expect(g1.order.id).toBeTruthy();
    expect(g2.order.id).toBeTruthy();

    await expect(
      createOrder(
        {
          paymentMethod: 'PAY_AT_STORE',
          guest,
          items: [{ variantId: variant._id.toString(), quantity: 1 }],
        },
        null,
        null
      )
    ).rejects.toMatchObject({ statusCode: 429, code: 'GUEST_PICKUP_LIMIT_REACHED' });

    // Cancel g1 via guest endpoint, mark g2 COLLECTED
    const cancelRes = await request(app)
      .post('/api/v1/orders/guest/cancel')
      .send({
        orderNumber: g1.order.orderNumber,
        token: g1.guestAccessToken,
        reason: 'Cannot visit today',
      });
    expect(cancelRes.status).toBe(200);

    await Order.updateOne(
      { _id: g2.order.id },
      {
        $set: {
          orderStatus: 'COLLECTED',
          paymentStatus: 'PAID',
          reservationStatus: 'COMMITTED',
          collectedAt: new Date(),
        },
      }
    );

    // Now guest can place 2 more orders again
    const g4 = await createOrder(
      {
        paymentMethod: 'PAY_AT_STORE',
        guest,
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      },
      null,
      null
    );
    const g5 = await createOrder(
      {
        paymentMethod: 'PAY_AT_STORE',
        guest,
        items: [{ variantId: variant._id.toString(), quantity: 1 }],
      },
      null,
      null
    );
    expect(g4.order.id).toBeTruthy();
    expect(g5.order.id).toBeTruthy();
  });
});
