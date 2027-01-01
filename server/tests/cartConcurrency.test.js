import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { Cart } from '../src/modules/cart/cart.model.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

async function createCustomerToken(email) {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  const user = await User.create({
    name: 'Cart Customer',
    email,
    phone: '9876543210',
    passwordHash,
    role: 'customer',
    isActive: true,
  });
  const res = await request(app).post('/api/v1/auth/login').send({
    email,
    password: 'TestPassword123',
  });
  return { user, token: res.body.data.accessToken };
}

async function seedVariant(sku, pricePaise = 25000, stock = 20) {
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
    description: 'Cart concurrency test product',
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

afterAll(async () => {
  await stopTestDB();
});

describe('Phase 3A.2 — Atomic Cart Mutation & Versioning', () => {
  it('preserves both items and increments cartVersion twice on concurrent additions of different variants', async () => {
    const { user, token } = await createCustomerToken('diff@cartconc.test');
    const v1 = await seedVariant('DIFF-1');
    const v2 = await seedVariant('DIFF-2');

    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/v1/cart/items')
        .set('Authorization', `Bearer ${token}`)
        .send({ variantId: v1._id.toString(), quantity: 2 }),
      request(app)
        .post('/api/v1/cart/items')
        .set('Authorization', `Bearer ${token}`)
        .send({ variantId: v2._id.toString(), quantity: 3 }),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const dbCart = await Cart.findOne({ userId: user._id }).lean();
    expect(dbCart.items).toHaveLength(2);
    expect(dbCart.cartVersion).toBe(2);

    const qtyByVariant = new Map(dbCart.items.map((i) => [i.variantId.toString(), i.quantity]));
    expect(qtyByVariant.get(v1._id.toString())).toBe(2);
    expect(qtyByVariant.get(v2._id.toString())).toBe(3);
  });

  it('combines quantities accurately with no duplicate entries on concurrent additions of the same variant', async () => {
    const { user, token } = await createCustomerToken('same@cartconc.test');
    const v = await seedVariant('SAME-1', 30000, 10);

    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/v1/cart/items')
        .set('Authorization', `Bearer ${token}`)
        .send({ variantId: v._id.toString(), quantity: 2 }),
      request(app)
        .post('/api/v1/cart/items')
        .set('Authorization', `Bearer ${token}`)
        .send({ variantId: v._id.toString(), quantity: 3 }),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const dbCart = await Cart.findOne({ userId: user._id }).lean();
    expect(dbCart.items).toHaveLength(1);
    expect(dbCart.items[0].quantity).toBe(5);
    expect(dbCart.cartVersion).toBe(2);
  });

  it('serializes concurrent update and remove deterministically with accurate cartVersion', async () => {
    const { user, token } = await createCustomerToken('updrem@cartconc.test');
    const v = await seedVariant('UPDREM-1', 20000, 10);

    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ variantId: v._id.toString(), quantity: 1 });
    const vAfterAdd = (await Cart.findOne({ userId: user._id }).lean()).cartVersion;
    expect(vAfterAdd).toBe(1);

    const [updRes, remRes] = await Promise.all([
      request(app)
        .patch(`/api/v1/cart/items/${v._id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ quantity: 4 }),
      request(app)
        .delete(`/api/v1/cart/items/${v._id}`)
        .set('Authorization', `Bearer ${token}`),
    ]);

    const dbCart = await Cart.findOne({ userId: user._id }).lean();

    if (updRes.status === 200 && remRes.status === 200) {
      // Either update ran first (version=3, item removed) or remove ran first (impossible for update 200)
      expect(dbCart.items).toHaveLength(0);
      expect(dbCart.cartVersion).toBe(3);
    } else {
      // Remove ran first -> update returned 404, only remove incremented cartVersion
      expect(remRes.status).toBe(200);
      expect(updRes.status).toBe(404);
      expect(dbCart.items).toHaveLength(0);
      expect(dbCart.cartVersion).toBe(2);
    }
  });

  it('serializes concurrent merge and add operations without overwriting each other', async () => {
    const { user, token } = await createCustomerToken('merge@cartconc.test');
    const v1 = await seedVariant('MRG-1');
    const v2 = await seedVariant('MRG-2');

    const [addRes, mergeRes] = await Promise.all([
      request(app)
        .post('/api/v1/cart/items')
        .set('Authorization', `Bearer ${token}`)
        .send({ variantId: v1._id.toString(), quantity: 2 }),
      request(app)
        .post('/api/v1/cart/merge')
        .set('Authorization', `Bearer ${token}`)
        .send({
          items: [
            { variantId: v1._id.toString(), quantity: 1 },
            { variantId: v2._id.toString(), quantity: 4 },
          ],
        }),
    ]);

    expect(addRes.status).toBe(200);
    expect(mergeRes.status).toBe(200);

    const dbCart = await Cart.findOne({ userId: user._id }).lean();
    expect(dbCart.items).toHaveLength(2);
    expect(dbCart.cartVersion).toBe(2);

    const qtyByVariant = new Map(dbCart.items.map((i) => [i.variantId.toString(), i.quantity]));
    expect(qtyByVariant.get(v1._id.toString())).toBe(3);
    expect(qtyByVariant.get(v2._id.toString())).toBe(4);
  });

  it('preserves newer cart state when real addCartItem races with checkout', async () => {
    const { user, token } = await createCustomerToken('checkout@cartconc.test');
    const v1 = await seedVariant('CK-1', 25000, 10);
    const v2 = await seedVariant('CK-2', 35000, 10);

    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ variantId: v1._id.toString(), quantity: 1 });

    const [checkoutRes, addRes] = await Promise.all([
      request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ paymentMethod: 'PAY_AT_STORE' }),
      request(app)
        .post('/api/v1/cart/items')
        .set('Authorization', `Bearer ${token}`)
        .send({ variantId: v2._id.toString(), quantity: 2 }),
    ]);

    expect(checkoutRes.status).toBe(201);
    expect(addRes.status).toBe(200);

    const dbCart = await Cart.findOne({ userId: user._id }).lean();
    const orderVariantIds = checkoutRes.body.data.order.items.map((i) => i.variantId);

    // If v2 was NOT included in the order, v2 MUST still be preserved in the cart!
    if (!orderVariantIds.includes(v2._id.toString())) {
      expect(dbCart.items.some((i) => i.variantId.toString() === v2._id.toString())).toBe(true);
    } else {
      expect(dbCart.items).toHaveLength(0);
    }
  });
});
