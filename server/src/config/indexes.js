import mongoose from 'mongoose';
import { logger } from './logger.js';
import { setIndexesReady } from './db.js';
import { User } from '../modules/users/user.model.js';
import { RefreshToken } from '../modules/auth/refreshToken.model.js';
import { Category } from '../modules/categories/category.model.js';
import { Brand } from '../modules/brands/brand.model.js';
import { Product } from '../modules/products/product.model.js';
import { ProductVariant } from '../modules/products/productVariant.model.js';
import { MediaAsset } from '../modules/media/mediaAsset.model.js';
import { InventoryTransaction } from '../modules/inventory/inventoryTransaction.model.js';
import { Cart } from '../modules/cart/cart.model.js';
import { Counter } from '../modules/orders/counter.model.js';
import { Order } from '../modules/orders/order.model.js';
import { Payment } from '../modules/payments/payment.model.js';
import { WebhookEvent } from '../modules/payments/webhookEvent.model.js';
import { Notification } from '../modules/notifications/notification.model.js';
import { StoreSetting } from '../modules/settings/storeSetting.model.js';
import { RateLimitEntry } from '../middleware/rateLimitEntry.model.js';
import { SchedulerLease } from '../jobs/schedulerLease.model.js';

/**
 * Complete explicit registry of all 17 application Mongoose models.
 * Ordered deterministically so production index initialization never depends
 * on route import order.
 */
export const ALL_MODELS = Object.freeze([
  Object.freeze({ name: 'User', model: User }),
  Object.freeze({ name: 'RefreshToken', model: RefreshToken }),
  Object.freeze({ name: 'Category', model: Category }),
  Object.freeze({ name: 'Brand', model: Brand }),
  Object.freeze({ name: 'Product', model: Product }),
  Object.freeze({ name: 'ProductVariant', model: ProductVariant }),
  Object.freeze({ name: 'MediaAsset', model: MediaAsset }),
  Object.freeze({ name: 'InventoryTransaction', model: InventoryTransaction }),
  Object.freeze({ name: 'Cart', model: Cart }),
  Object.freeze({ name: 'Counter', model: Counter }),
  Object.freeze({ name: 'Order', model: Order }),
  Object.freeze({ name: 'Payment', model: Payment }),
  Object.freeze({ name: 'WebhookEvent', model: WebhookEvent }),
  Object.freeze({ name: 'Notification', model: Notification }),
  Object.freeze({ name: 'StoreSetting', model: StoreSetting }),
  Object.freeze({ name: 'RateLimitEntry', model: RateLimitEntry }),
  Object.freeze({ name: 'SchedulerLease', model: SchedulerLease }),
]);

/**
 * Sequentially ensures all declared schema indexes exist using MongoDB's
 * non-destructive createIndexes() behavior (never syncIndexes(), which can drop indexes).
 * Fails fast on connection unavailability, conflicting index options, or duplicate data.
 */
export async function ensureDatabaseIndexes({
  connection = mongoose.connection,
  models = ALL_MODELS,
  log = logger,
} = {}) {
  if (!connection || connection.readyState !== 1 || !connection.db) {
    setIndexesReady(false);
    throw new Error('MongoDB connection is not ready for index initialization');
  }

  setIndexesReady(false);
  const ensuredModels = [];

  try {
    for (const { name, model } of models) {
      await model.createIndexes();
      ensuredModels.push(name);
    }

    setIndexesReady(true);
    log.info(
      { modelCount: ensuredModels.length, models: ensuredModels },
      'Database indexes ensured (non-destructive createIndexes)'
    );

    return { totalModels: ensuredModels.length, ensuredModels };
  } catch (err) {
    setIndexesReady(false);
    log.error(
      { completedModels: ensuredModels, err: err?.message },
      'Database index initialization failed'
    );
    throw err;
  }
}
