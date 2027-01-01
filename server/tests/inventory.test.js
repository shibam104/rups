import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { InventoryTransaction } from '../src/modules/inventory/inventoryTransaction.model.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

async function createUserAndToken(role, email) {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  const user = await User.create({
    name: `${role} user`,
    email,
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

async function seedVariant({
  sku = 'INV-SKU-1',
  lowStockThreshold = 5,
  isActive = true,
  isArchived = false,
  productActive = true,
  productArchived = false,
} = {}) {
  const category = await Category.create({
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
    description: 'Inventory test product',
    categoryId: category._id,
    brandId: brand._id,
    hasVariants: false,
    isActive: productActive,
    isArchived: productArchived,
  });
  const variant = await ProductVariant.create({
    productId: product._id,
    sku,
    label: 'Default',
    optionKey: '__default__',
    pricePaise: 49900,
    stockQuantity: 0,
    reservedQuantity: 0,
    lowStockThreshold,
    isActive,
    isArchived,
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

describe('Inventory Engine (Phase 2D)', () => {
  it('records INITIAL_STOCK once, rejects repeat initialization, and handles restock/adjust in & out', async () => {
    const admin = await createUserAndToken('admin', 'admin1@inv.test');
    const { product, variant } = await seedVariant({ sku: 'LIP-INIT' });

    // INITIAL_STOCK succeeds once
    const init = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'INITIAL_STOCK',
        quantity: 20,
        reason: 'Opening store count',
      });
    expect(init.status).toBe(200);
    expect(init.body.data.variant.stockQuantity).toBe(20);
    expect(init.body.data.variant.reservedQuantity).toBe(0);
    expect(init.body.data.variant.availableQuantity).toBe(20);
    expect(init.body.data.transaction).toEqual(
      expect.objectContaining({
        productId: product._id.toString(),
        variantId: variant._id.toString(),
        orderId: null,
        type: 'INITIAL_STOCK',
        stockDelta: 20,
        reservedDelta: 0,
        stockAfter: 20,
        reservedAfter: 0,
        reason: 'Opening store count',
        performedBy: admin.user._id.toString(),
      })
    );

    // Repeat INITIAL_STOCK rejected
    const repeatInit = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'INITIAL_STOCK',
        quantity: 10,
        reason: 'Duplicate open count',
      });
    expect(repeatInit.status).toBe(409);
    expect(repeatInit.body.error.code).toBe('INITIAL_STOCK_ALREADY_SET');

    // RESTOCK increases stock
    const restock = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'RESTOCK',
        quantity: 15,
        reason: 'Supplier delivery #12',
      });
    expect(restock.status).toBe(200);
    expect(restock.body.data.variant.stockQuantity).toBe(35);
    expect(restock.body.data.transaction.stockDelta).toBe(15);
    expect(restock.body.data.transaction.stockAfter).toBe(35);

    // ADJUST_IN increases stock
    const adjIn = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'ADJUST_IN',
        quantity: 5,
        reason: 'Found extra units in backroom',
      });
    expect(adjIn.status).toBe(200);
    expect(adjIn.body.data.variant.stockQuantity).toBe(40);

    // ADJUST_OUT decreases stock when sufficient unreserved stock exists
    const adjOut = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'ADJUST_OUT',
        quantity: 10,
        reason: 'Damaged packaging write-off',
      });
    expect(adjOut.status).toBe(200);
    expect(adjOut.body.data.variant.stockQuantity).toBe(30);
    expect(adjOut.body.data.transaction.stockDelta).toBe(-10);
    expect(adjOut.body.data.transaction.stockAfter).toBe(30);
  });

  it('prevents ADJUST_OUT below reservedQuantity and prevents INITIAL_STOCK after prior history returns to 0', async () => {
    const admin = await createUserAndToken('admin', 'admin2@inv.test');
    const { variant } = await seedVariant({ sku: 'RES-GUARD' });

    await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'INITIAL_STOCK',
        quantity: 10,
        reason: 'Initial',
      });

    // Simulate 6 units reserved (Phase 3 will do this via checkout)
    await ProductVariant.updateOne({ _id: variant._id }, { $set: { reservedQuantity: 6 } });

    // Attempt to remove 5 units when only 4 are available -> rejected (409)
    const tooMuch = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'ADJUST_OUT',
        quantity: 5,
        reason: 'Shrinkage',
      });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error.code).toBe('INSUFFICIENT_UNRESERVED_STOCK');

    // Removing 4 units leaves stock == reserved (6 == 6) -> allowed
    const exact = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'ADJUST_OUT',
        quantity: 4,
        reason: 'Remove remaining unreserved',
      });
    expect(exact.status).toBe(200);
    expect(exact.body.data.variant.stockQuantity).toBe(6);
    expect(exact.body.data.variant.availableQuantity).toBe(0);

    // Even if stock returns to 0 with prior history, INITIAL_STOCK is still blocked
    await ProductVariant.updateOne({ _id: variant._id }, { $set: { reservedQuantity: 0 } });
    await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'ADJUST_OUT',
        quantity: 6,
        reason: 'Zero out',
      });

    const retryInit = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'INITIAL_STOCK',
        quantity: 5,
        reason: 'Should fail',
      });
    expect(retryInit.status).toBe(409);
    expect(retryInit.body.error.code).toBe('INITIAL_STOCK_ALREADY_SET');
  });

  it('rejects invalid quantities, unknown fields, client-supplied deltas/productId/performedBy, and missing variant', async () => {
    const admin = await createUserAndToken('admin', 'admin3@inv.test');
    const { variant } = await seedVariant({ sku: 'VAL-TEST' });

    for (const badQty of [0, -5, 1.5, Number.MAX_SAFE_INTEGER + 10, '10', null]) {
      const res = await request(app)
        .post('/api/v1/admin/inventory/adjust')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          variantId: variant._id.toString(),
          type: 'RESTOCK',
          quantity: badQty,
          reason: 'Invalid quantity test',
        });
      expect(res.status).toBe(422);
    }

    // Reject client-supplied productId, stockDelta, stockAfter, performedBy
    for (const extra of [
      { productId: variant.productId.toString() },
      { stockDelta: 10 },
      { stockAfter: 100 },
      { performedBy: admin.user._id.toString() },
    ]) {
      const res = await request(app)
        .post('/api/v1/admin/inventory/adjust')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          variantId: variant._id.toString(),
          type: 'RESTOCK',
          quantity: 2,
          reason: 'Extra field test',
          ...extra,
        });
      expect(res.status).toBe(422);
    }

    // Missing variant returns 404
    const missing = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: new mongoose.Types.ObjectId().toString(),
        type: 'RESTOCK',
        quantity: 5,
        reason: 'Missing variant',
      });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('VARIANT_NOT_FOUND');
  });

  it('rolls back variant stock update cleanly when ledger insert fails', async () => {
    const admin = await createUserAndToken('admin', 'admin4@inv.test');
    const { variant } = await seedVariant({ sku: 'ROLL-INV' });

    vi.spyOn(InventoryTransaction, 'create').mockRejectedValueOnce(
      new Error('Simulated ledger failure')
    );

    const res = await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        variantId: variant._id.toString(),
        type: 'RESTOCK',
        quantity: 25,
        reason: 'Should roll back',
      });
    expect(res.status).toBe(500);

    const dbVariant = await ProductVariant.findById(variant._id).lean();
    expect(dbVariant.stockQuantity).toBe(0);
    expect(await InventoryTransaction.countDocuments({ variantId: variant._id })).toBe(0);
  });

  it('handles concurrent adjustments and concurrent INITIAL_STOCK safely with real transactions', async () => {
    const admin = await createUserAndToken('admin', 'admin5@inv.test');
    const { variant } = await seedVariant({ sku: 'RACE-INV' });

    // Concurrent INITIAL_STOCK: exactly one succeeds
    const [init1, init2] = await Promise.all([
      request(app)
        .post('/api/v1/admin/inventory/adjust')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          variantId: variant._id.toString(),
          type: 'INITIAL_STOCK',
          quantity: 10,
          reason: 'Init A',
        }),
      request(app)
        .post('/api/v1/admin/inventory/adjust')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          variantId: variant._id.toString(),
          type: 'INITIAL_STOCK',
          quantity: 15,
          reason: 'Init B',
        }),
    ]);

    expect([init1.status, init2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const afterInit = await ProductVariant.findById(variant._id).lean();
    expect(await InventoryTransaction.countDocuments({ variantId: variant._id })).toBe(1);

    // Concurrent RESTOCK (+5 each x 5) -> zero lost updates
    const restocks = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        request(app)
          .post('/api/v1/admin/inventory/adjust')
          .set('Authorization', `Bearer ${admin.token}`)
          .send({
            variantId: variant._id.toString(),
            type: 'RESTOCK',
            quantity: 5,
            reason: `Batch ${i + 1}`,
          })
      )
    );
    expect(restocks.every((r) => r.status === 200)).toBe(true);

    const afterRestock = await ProductVariant.findById(variant._id).lean();
    expect(afterRestock.stockQuantity).toBe(afterInit.stockQuantity + 25);
    expect(await InventoryTransaction.countDocuments({ variantId: variant._id })).toBe(6);

    // Concurrent ADJUST_OUT exceeding available stock never goes negative
    const totalNow = afterRestock.stockQuantity;
    const [out1, out2] = await Promise.all([
      request(app)
        .post('/api/v1/admin/inventory/adjust')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          variantId: variant._id.toString(),
          type: 'ADJUST_OUT',
          quantity: Math.ceil(totalNow * 0.6),
          reason: 'Out A',
        }),
      request(app)
        .post('/api/v1/admin/inventory/adjust')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          variantId: variant._id.toString(),
          type: 'ADJUST_OUT',
          quantity: Math.ceil(totalNow * 0.6),
          reason: 'Out B',
        }),
    ]);
    expect([out1.status, out2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    expect((await ProductVariant.findById(variant._id).lean()).stockQuantity).toBeGreaterThanOrEqual(
      0
    );
  });

  it('enforces authorization (admin-only adjust, staff+ read), history pagination, low-stock availability, and ledger immutability', async () => {
    const admin = await createUserAndToken('admin', 'admin6@inv.test');
    const staff = await createUserAndToken('staff', 'staff@inv.test');
    const customer = await createUserAndToken('customer', 'cust@inv.test');

    // Active variant with stock=8, reserved=4, threshold=5 -> available=4 <= 5 (LOW STOCK!)
    const { variant: lowVar } = await seedVariant({ sku: 'LOW-AVAIL', lowStockThreshold: 5 });
    // Healthy variant: stock=10, reserved=0, threshold=5 -> available=10 > 5
    const { variant: okVar } = await seedVariant({ sku: 'OK-STOCK', lowStockThreshold: 5 });
    // Inactive/archived variants should be excluded from low-stock
    await seedVariant({ sku: 'INACT-VAR', lowStockThreshold: 5, isActive: false });
    await seedVariant({ sku: 'ARCH-PROD', lowStockThreshold: 5, productActive: false, productArchived: true });

    await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ variantId: lowVar._id.toString(), type: 'INITIAL_STOCK', quantity: 8, reason: 'Open' });
    await ProductVariant.updateOne({ _id: lowVar._id }, { $set: { reservedQuantity: 4 } });

    await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ variantId: okVar._id.toString(), type: 'INITIAL_STOCK', quantity: 10, reason: 'Open' });
    await request(app)
      .post('/api/v1/admin/inventory/adjust')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ variantId: okVar._id.toString(), type: 'RESTOCK', quantity: 2, reason: 'Top-up' });

    // Customer denied everything
    expect(
      (
        await request(app)
          .get('/api/v1/admin/inventory/low-stock')
          .set('Authorization', `Bearer ${customer.token}`)
      ).status
    ).toBe(403);

    // Staff denied adjust, allowed reads
    expect(
      (
        await request(app)
          .post('/api/v1/admin/inventory/adjust')
          .set('Authorization', `Bearer ${staff.token}`)
          .send({
            variantId: lowVar._id.toString(),
            type: 'RESTOCK',
            quantity: 5,
            reason: 'Unauthorized staff attempt',
          })
      ).status
    ).toBe(403);

    const lowRes = await request(app)
      .get('/api/v1/admin/inventory/low-stock')
      .set('Authorization', `Bearer ${staff.token}`);
    expect(lowRes.status).toBe(200);
    expect(lowRes.body.data.map((i) => i.sku)).toEqual(['LOW-AVAIL']);
    expect(lowRes.body.data[0].availableQuantity).toBe(4);
    expect(lowRes.body.data[0].stockQuantity).toBe(8);
    expect(lowRes.body.data[0].reservedQuantity).toBe(4);

    // History newest-first + pagination
    const hist = await request(app)
      .get(`/api/v1/admin/inventory/variants/${okVar._id}/transactions?page=1&limit=1`)
      .set('Authorization', `Bearer ${staff.token}`);
    expect(hist.status).toBe(200);
    expect(hist.body.data).toHaveLength(1);
    expect(hist.body.data[0].type).toBe('RESTOCK');
    expect(hist.body.pagination.total).toBe(2);
    expect(hist.body.pagination.hasNext).toBe(true);

    // Append-only ledger immutability guards (document, query, and bulkWrite)
    const existingEntry = await InventoryTransaction.findOne({ variantId: okVar._id });
    expect(existingEntry).toBeTruthy();
    const originalReason = existingEntry.reason;

    // 1. Existing document .save() rejected
    existingEntry.reason = 'tampered via save';
    await expect(existingEntry.save()).rejects.toThrow(/append-only ledger/i);

    // 2. Document-level deleteOne() rejected
    await expect(existingEntry.deleteOne()).rejects.toThrow(/append-only ledger/i);

    // 3. Query-level update / replace / delete rejected
    await expect(
      InventoryTransaction.updateOne({ _id: existingEntry._id }, { $set: { reason: 'tampered' } })
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.updateMany({ variantId: okVar._id }, { $set: { reason: 'tampered' } })
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.findOneAndUpdate(
        { _id: existingEntry._id },
        { $set: { reason: 'tampered' } }
      )
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.findOneAndReplace(
        { _id: existingEntry._id },
        { ...existingEntry.toObject(), reason: 'tampered via findOneAndReplace' }
      )
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.replaceOne(
        { _id: existingEntry._id },
        { ...existingEntry.toObject(), reason: 'tampered via replaceOne' }
      )
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.deleteOne({ _id: existingEntry._id })
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.deleteMany({ variantId: okVar._id })
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.findOneAndDelete({ _id: existingEntry._id })
    ).rejects.toThrow(/append-only ledger/i);

    // 4. bulkWrite() rejects update, replace, and delete ops
    await expect(
      InventoryTransaction.bulkWrite([
        {
          updateOne: {
            filter: { _id: existingEntry._id },
            update: { $set: { reason: 'bulk update' } },
          },
        },
      ])
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.bulkWrite([
        {
          replaceOne: {
            filter: { _id: existingEntry._id },
            replacement: { ...existingEntry.toObject(), reason: 'bulk replace' },
          },
        },
      ])
    ).rejects.toThrow(/append-only ledger/i);
    await expect(
      InventoryTransaction.bulkWrite([
        { deleteOne: { filter: { _id: existingEntry._id } } },
      ])
    ).rejects.toThrow(/append-only ledger/i);

    // Original ledger record remains completely unchanged
    const verified = await InventoryTransaction.findById(existingEntry._id).lean();
    expect(verified.reason).toBe(originalReason);

    // Legitimate insertOne via bulkWrite is still permitted
    const bulkInsertRes = await InventoryTransaction.bulkWrite([
      {
        insertOne: {
          document: {
            productId: existingEntry.productId,
            variantId: existingEntry.variantId,
            orderId: null,
            type: 'ADJUST_IN',
            stockDelta: 1,
            reservedDelta: 0,
            stockAfter: 13,
            reservedAfter: 0,
            reason: 'Legitimate append-only bulk insert',
            performedBy: admin.user._id,
          },
        },
      },
    ]);
    expect(bulkInsertRes.insertedCount).toBe(1);
  });
});
