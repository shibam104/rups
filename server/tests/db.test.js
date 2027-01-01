import { describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import {
  areIndexesReady,
  connectDB,
  disconnectDB,
  verifyTransactionSupport,
} from '../src/config/db.js';
import { ALL_MODELS, ensureDatabaseIndexes } from '../src/config/indexes.js';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Order } from '../src/modules/orders/order.model.js';
import { Payment } from '../src/modules/payments/payment.model.js';
import { WebhookEvent } from '../src/modules/payments/webhookEvent.model.js';
import { MediaAsset } from '../src/modules/media/mediaAsset.model.js';
import { Notification } from '../src/modules/notifications/notification.model.js';
import { InventoryTransaction } from '../src/modules/inventory/inventoryTransaction.model.js';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { resetEnvCache } from '../src/config/env.js';
import { applyTestEnv, startTestDB, stopTestDB } from './setup.js';

describe('MongoDB transaction-support check', () => {
  it('succeeds on a replica set connection', async () => {
    await startTestDB();
    try {
      const info = await verifyTransactionSupport(mongoose.connection);
      expect(info.topology).toBe('replicaSet');
      expect(info.setName).toBeTruthy();
    } finally {
      await stopTestDB();
    }
  });

  it('fails fast when topology is standalone (no replica set)', async () => {
    const fakeStandalone = {
      readyState: 1,
      db: {
        admin: () => ({
          command: async () => ({
            ok: 1,
            logicalSessionTimeoutMinutes: 30,
          }),
        }),
      },
    };

    await expect(verifyTransactionSupport(fakeStandalone)).rejects.toThrow(
      /does not support multi-document transactions/i
    );
  });

  it('fails fast when logical sessions are unavailable', async () => {
    const fakeNoSessions = {
      readyState: 1,
      db: {
        admin: () => ({
          command: async () => ({
            ok: 1,
            setName: 'rs0',
            logicalSessionTimeoutMinutes: null,
          }),
        }),
      },
    };

    await expect(verifyTransactionSupport(fakeNoSessions)).rejects.toThrow(
      /does not support multi-document transactions/i
    );
  });
});

describe('DB-001 — Production index initialization', () => {
  it('registers all 15 application models and initializes indexes non-destructively with autoIndex disabled', async () => {
    expect(ALL_MODELS).toHaveLength(17);

    const replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    const prevNodeEnv = process.env.NODE_ENV;
    const uri = replSet.getUri('cosmetics_index_test');

    try {
      applyTestEnv(uri);
      const app = createApp();

      // Switch NODE_ENV to production so connectDB() disables autoIndex (production behavior)
      process.env.NODE_ENV = 'production';
      await connectDB(uri);
      expect(areIndexesReady()).toBe(false);

      // Readiness MUST return 503 until required indexes are initialized
      const notReadyRes = await request(app).get('/ready');
      expect(notReadyRes.status).toBe(503);
      expect(notReadyRes.body.data.indexes).toBe('not_ready');

      // Ensure non-destructive createIndexes() initializes all declared indexes
      const result = await ensureDatabaseIndexes();
      expect(result.totalModels).toBe(17);
      expect(areIndexesReady()).toBe(true);

      const readyRes = await request(app).get('/ready');
      expect(readyRes.status).toBe(200);
      expect(readyRes.body.data.indexes).toBe('ready');

      // Create an extra custom index and re-run ensureDatabaseIndexes():
      // createIndexes() must be idempotent and MUST NOT drop custom indexes (unlike syncIndexes()).
      await User.collection.createIndex({ createdAt: -1 }, { name: 'custom_keep_idx' });
      await ensureDatabaseIndexes();
      const userIndexes = await User.collection.indexes();
      expect(userIndexes.some((idx) => idx.name === 'custom_keep_idx')).toBe(true);
      expect(userIndexes.some((idx) => idx.key?.email === 1 && idx.unique === true)).toBe(true);

      // Verify key compound, partial, sparse, and TTL indexes exist
      const orderIndexes = await Order.collection.indexes();
      expect(
        orderIndexes.some(
          (idx) =>
            idx.key?.idempotencyScope === 1 &&
            idx.key?.idempotencyKey === 1 &&
            idx.unique === true
        )
      ).toBe(true);
      expect(
        orderIndexes.some(
          (idx) =>
            idx.key?.userId === 1 &&
            idx.key?.paymentMethod === 1 &&
            idx.key?.orderStatus === 1 &&
            idx.key?.reservationStatus === 1
        )
      ).toBe(true);

      const paymentIndexes = await Payment.collection.indexes();
      expect(
        paymentIndexes.some((idx) => idx.key?.razorpayOrderId === 1 && idx.unique === true)
      ).toBe(true);
      expect(
        paymentIndexes.some(
          (idx) => idx.key?.['orphanPaymentDetails.razorpayRefundId'] === 1 && idx.unique === true
        )
      ).toBe(true);

      const refreshIndexes = await mongoose.connection.collection('refresh_tokens').indexes();
      expect(
        refreshIndexes.some((idx) => idx.key?.expiresAt === 1 && idx.expireAfterSeconds === 0)
      ).toBe(true);

      const rateLimitIndexes = await mongoose.connection.collection('rate_limit_entries').indexes();
      expect(rateLimitIndexes.some((idx) => idx.key?.key === 1 && idx.unique === true)).toBe(true);
      expect(
        rateLimitIndexes.some((idx) => idx.key?.expiresAt === 1 && idx.expireAfterSeconds === 0)
      ).toBe(true);

      const schedLeaseIndexes = await mongoose.connection.collection('scheduler_leases').indexes();
      expect(schedLeaseIndexes.some((idx) => idx.key?.expiresAt === 1)).toBe(true);

      const mediaIndexes = await MediaAsset.collection.indexes();
      expect(
        mediaIndexes.some(
          (idx) =>
            idx.key?.environment === 1 &&
            idx.key?.createdAt === -1 &&
            idx.key?._id === -1
        )
      ).toBe(true);
      expect(
        mediaIndexes.some(
          (idx) =>
            idx.key?.environment === 1 &&
            idx.key?.status === 1 &&
            idx.key?.createdAt === -1 &&
            idx.key?._id === -1
        )
      ).toBe(true);
      expect(
        mediaIndexes.some(
          (idx) =>
            idx.key?.environment === 1 &&
            idx.key?.purpose === 1 &&
            idx.key?.status === 1 &&
            idx.key?.createdAt === -1 &&
            idx.key?._id === -1
        )
      ).toBe(true);
      expect(
        mediaIndexes.some(
          (idx) =>
            idx.key?.status === 1 &&
            idx.key?.deleteNeedsManualReview === 1 &&
            idx.key?.deleteLeaseExpiresAt === 1 &&
            idx.key?.deleteNextRetryAt === 1
        )
      ).toBe(true);

      // Verify duplicate records are actually rejected by created unique indexes
      await User.create({ name: 'A', email: 'dup@idx.test', passwordHash: 'hash', role: 'customer' });
      await expect(
        User.create({ name: 'B', email: 'dup@idx.test', passwordHash: 'hash', role: 'customer' })
      ).rejects.toMatchObject({ code: 11000 });

      await Brand.create({ name: 'Glow', slug: 'glow-1' });
      await expect(Brand.create({ name: 'glow', slug: 'glow-2' })).rejects.toMatchObject({
        code: 11000,
      });

      const oid = new mongoose.Types.ObjectId();
      await Order.create({
        orderNumber: 'ORD-IDX-1',
        isGuestOrder: true,
        customerSnapshot: { name: 'G', email: 'g@idx.test' },
        items: [
          {
            productId: oid,
            variantId: oid,
            sku: 'IDX-1',
            name: 'P',
            variantLabel: 'V',
            brandName: 'B',
            categoryName: 'C',
            unitPricePaise: 1000,
            quantity: 1,
            lineTotalPaise: 1000,
          },
        ],
        subtotalPaise: 1000,
        taxSnapshot: { mode: 'NONE', label: 'Tax', rateBps: 0, taxablePaise: 1000, taxPaise: 0 },
        totalPaise: 1000,
        paymentMethod: 'PAY_AT_STORE',
        orderStatus: 'CONFIRMED',
        paymentStatus: 'PENDING',
        reservationStatus: 'RESERVED',
        reservationExpiresAt: new Date(Date.now() + 60_000),
        idempotencyScope: 'guest:g@idx.test',
        idempotencyKey: 'idem-idx-1',
      });
      await expect(
        Order.create({
          orderNumber: 'ORD-IDX-2',
          isGuestOrder: true,
          customerSnapshot: { name: 'G', email: 'g@idx.test' },
          items: [
            {
              productId: oid,
              variantId: oid,
              sku: 'IDX-1',
              name: 'P',
              variantLabel: 'V',
              brandName: 'B',
              categoryName: 'C',
              unitPricePaise: 1000,
              quantity: 1,
              lineTotalPaise: 1000,
            },
          ],
          subtotalPaise: 1000,
          taxSnapshot: { mode: 'NONE', label: 'Tax', rateBps: 0, taxablePaise: 1000, taxPaise: 0 },
          totalPaise: 1000,
          paymentMethod: 'PAY_AT_STORE',
          orderStatus: 'CONFIRMED',
          paymentStatus: 'PENDING',
          reservationStatus: 'RESERVED',
          reservationExpiresAt: new Date(Date.now() + 60_000),
          idempotencyScope: 'guest:g@idx.test',
          idempotencyKey: 'idem-idx-1',
        })
      ).rejects.toMatchObject({ code: 11000 });

      await WebhookEvent.create({
        provider: 'RAZORPAY',
        eventId: 'evt_idx_dup',
        eventType: 'payment.captured',
      });
      await expect(
        WebhookEvent.create({
          provider: 'RAZORPAY',
          eventId: 'evt_idx_dup',
          eventType: 'payment.captured',
        })
      ).rejects.toMatchObject({ code: 11000 });

      await MediaAsset.create({
        publicId: 'prod/products/idx1',
        url: 'https://res.cloudinary.com/demo/image/upload/prod/products/idx1.webp',
        purpose: 'products',
        environment: 'prod',
        format: 'webp',
        width: 100,
        height: 100,
        bytes: 1000,
      });
      await expect(
        MediaAsset.create({
          publicId: 'prod/products/idx1',
          url: 'https://res.cloudinary.com/demo/image/upload/prod/products/idx1.webp',
          purpose: 'products',
          environment: 'prod',
          format: 'webp',
          width: 100,
          height: 100,
          bytes: 1000,
        })
      ).rejects.toMatchObject({ code: 11000 });

      await Notification.create({
        idempotencyKey: 'notif-idx-1',
        eventType: 'ORDER_CONFIRMED_PAY_AT_STORE',
        recipientEmail: 'g@idx.test',
        orderId: oid,
      });
      await expect(
        Notification.create({
          idempotencyKey: 'notif-idx-1',
          eventType: 'ORDER_CONFIRMED_PAY_AT_STORE',
          recipientEmail: 'g@idx.test',
          orderId: oid,
        })
      ).rejects.toMatchObject({ code: 11000 });

      await InventoryTransaction.create({
        productId: oid,
        variantId: oid,
        type: 'INITIAL_STOCK',
        stockDelta: 5,
        reservedDelta: 0,
        stockAfter: 5,
        reservedAfter: 0,
        reason: 'init',
      });
      await expect(
        InventoryTransaction.create({
          productId: oid,
          variantId: oid,
          type: 'INITIAL_STOCK',
          stockDelta: 5,
          reservedDelta: 0,
          stockAfter: 10,
          reservedAfter: 0,
          reason: 'dup init',
        })
      ).rejects.toMatchObject({ code: 11000 });

      // Simulate index initialization failure -> readiness MUST revert to false (503)
      const spy = vi
        .spyOn(User, 'createIndexes')
        .mockRejectedValueOnce(new Error('IndexOptionsConflict'));
      await expect(ensureDatabaseIndexes()).rejects.toThrow(/IndexOptionsConflict/);
      expect(areIndexesReady()).toBe(false);
      const failReadyRes = await request(app).get('/ready');
      expect(failReadyRes.status).toBe(503);
      expect(failReadyRes.body.data.indexes).toBe('not_ready');
      spy.mockRestore();
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      resetEnvCache();
      await disconnectDB();
      await replSet.stop();
    }
  });
});
