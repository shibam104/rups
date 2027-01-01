import mongoose from 'mongoose';
import { AppError } from '../../utils/AppError.js';
import { Product } from '../products/product.model.js';
import { ProductVariant } from '../products/productVariant.model.js';
import { Cart } from './cart.model.js';

const MAX_QTY_PER_ITEM = 99;

/**
 * Ensures the customer's cart document exists before starting a mutation transaction.
 * Avoids duplicate-key races when two concurrent requests add the very first item.
 */
async function ensureCartExists(userId) {
  try {
    await Cart.updateOne(
      { userId },
      { $setOnInsert: { userId, items: [], cartVersion: 0 } },
      { upsert: true }
    );
  } catch (err) {
    if (err?.code !== 11000) {
      throw err;
    }
  }
}

/**
 * Runs a cart mutation inside a MongoDB transaction with strict monotonic
 * `cartVersion` compare-and-increment. Concurrent mutations on the same cart
 * serialize cleanly via MongoDB document-level write locks and transaction retries.
 *
 * Note: stock checks here are advisory UX checks only. Authoritative stock
 * validation and atomic reservation always occur during checkout.
 */
async function runCartMutation(userId, mutator) {
  await ensureCartExists(userId);

  const dbSession = await mongoose.startSession();
  try {
    await dbSession.withTransaction(async () => {
      const cart = await Cart.findOne({ userId }).session(dbSession).lean();
      if (!cart) {
        throw new Error('Cart document unexpectedly missing inside transaction');
      }

      const nextItems = await mutator(cart.items || [], dbSession);
      if (nextItems === null) {
        // Explicit no-op signaled by mutator (e.g. removing a non-existent item)
        return;
      }

      const updated = await Cart.findOneAndUpdate(
        { userId, cartVersion: cart.cartVersion ?? 0 },
        { $set: { items: nextItems }, $inc: { cartVersion: 1 } },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!updated) {
        throw new AppError('CART_CONFLICT', 'Cart changed concurrently; please retry', 409);
      }
    });
  } finally {
    await dbSession.endSession();
  }

  return hydrateCart(userId);
}

async function loadEligibleVariant(variantId, dbSession = null) {
  const varQuery = ProductVariant.findById(variantId);
  if (dbSession) varQuery.session(dbSession);
  const variant = await varQuery.lean();

  if (!variant || !variant.isActive || variant.isArchived) {
    throw new AppError('VARIANT_UNAVAILABLE', 'Selected product variant is unavailable', 404);
  }

  const prodQuery = Product.findById(variant.productId);
  if (dbSession) prodQuery.session(dbSession);
  const product = await prodQuery.lean();

  if (!product || !product.isActive || product.isArchived) {
    throw new AppError('PRODUCT_UNAVAILABLE', 'Selected product is unavailable', 404);
  }

  return { variant, product };
}

/**
 * Hydrates a cart with live prices, images, and availability from product_variants.
 * Prices are never persisted in the cart collection.
 */
async function hydrateCart(userId) {
  const cart = await Cart.findOne({ userId }).lean();
  if (!cart || cart.items.length === 0) {
    return { items: [], subtotalPaise: 0, itemCount: 0, cartVersion: cart?.cartVersion ?? 0 };
  }

  const variantIds = cart.items.map((i) => i.variantId);
  const productIds = [...new Set(cart.items.map((i) => i.productId.toString()))];

  const [variants, products] = await Promise.all([
    ProductVariant.find({ _id: { $in: variantIds } }).lean(),
    Product.find({ _id: { $in: productIds } }).lean(),
  ]);

  const variantMap = new Map(variants.map((v) => [v._id.toString(), v]));
  const productMap = new Map(products.map((p) => [p._id.toString(), p]));

  let subtotalPaise = 0;
  let itemCount = 0;

  const items = cart.items.map((item) => {
    const variant = variantMap.get(item.variantId.toString());
    const product = productMap.get(item.productId.toString());

    const isAvailable = Boolean(
      variant &&
        variant.isActive &&
        !variant.isArchived &&
        product &&
        product.isActive &&
        !product.isArchived
    );

    const availableQuantity = variant
      ? Math.max(0, variant.stockQuantity - variant.reservedQuantity)
      : 0;
    const unitPricePaise = variant ? variant.pricePaise : null;
    const lineTotalPaise = isAvailable && unitPricePaise ? unitPricePaise * item.quantity : null;

    if (lineTotalPaise !== null) {
      subtotalPaise += lineTotalPaise;
    }
    itemCount += item.quantity;

    const imageUrl = variant?.images?.[0]?.url || product?.images?.[0]?.url || null;

    return {
      productId: item.productId.toString(),
      variantId: item.variantId.toString(),
      sku: variant?.sku || null,
      name: product?.name || 'Unavailable product',
      slug: product?.slug || null,
      variantLabel: variant?.label || null,
      optionValues: variant?.optionValues || {},
      imageUrl,
      unitPricePaise,
      quantity: item.quantity,
      lineTotalPaise,
      availableQuantity,
      isAvailable,
      inStock: isAvailable && availableQuantity >= item.quantity,
    };
  });

  return { items, subtotalPaise, itemCount, cartVersion: cart.cartVersion ?? 0 };
}

export async function getCart(userId) {
  return hydrateCart(userId);
}

export async function addCartItem(userId, { variantId, quantity }) {
  return runCartMutation(userId, async (currentItems, dbSession) => {
    const { variant, product } = await loadEligibleVariant(variantId, dbSession);
    const available = Math.max(0, variant.stockQuantity - variant.reservedQuantity);

    const items = currentItems.map((i) => ({ ...i }));
    const existing = items.find((i) => i.variantId.toString() === variantId);
    const nextQty = (existing ? existing.quantity : 0) + quantity;

    if (nextQty > MAX_QTY_PER_ITEM) {
      throw new AppError(
        'QUANTITY_LIMIT_EXCEEDED',
        `Quantity cannot exceed ${MAX_QTY_PER_ITEM} per item`,
        409
      );
    }

    if (nextQty > available) {
      throw new AppError(
        'INSUFFICIENT_STOCK',
        `Only ${available} unit(s) available for ${variant.sku}`,
        409,
        [{ variantId, requested: nextQty, available }]
      );
    }

    if (existing) {
      existing.quantity = nextQty;
    } else {
      items.push({
        productId: product._id,
        variantId: variant._id,
        quantity: nextQty,
        addedAt: new Date(),
      });
    }

    return items;
  });
}

export async function updateCartItem(userId, variantId, quantity) {
  return runCartMutation(userId, async (currentItems, dbSession) => {
    const items = currentItems.map((i) => ({ ...i }));
    const idx = items.findIndex((i) => i.variantId.toString() === variantId);
    if (idx === -1) {
      throw new AppError('NOT_FOUND', 'Cart item not found', 404);
    }

    if (quantity === 0) {
      items.splice(idx, 1);
      return items;
    }

    const { variant } = await loadEligibleVariant(variantId, dbSession);
    const available = Math.max(0, variant.stockQuantity - variant.reservedQuantity);
    if (quantity > available) {
      throw new AppError(
        'INSUFFICIENT_STOCK',
        `Only ${available} unit(s) available for ${variant.sku}`,
        409,
        [{ variantId, requested: quantity, available }]
      );
    }

    items[idx].quantity = quantity;
    return items;
  });
}

export async function removeCartItem(userId, variantId) {
  return runCartMutation(userId, async (currentItems) => {
    const nextItems = currentItems.filter((i) => i.variantId.toString() !== variantId);
    if (nextItems.length === currentItems.length) {
      return null;
    }
    return nextItems.map((i) => ({ ...i }));
  });
}

export async function clearCart(userId) {
  return runCartMutation(userId, async (currentItems) => {
    if (currentItems.length === 0) {
      return null;
    }
    return [];
  });
}

/**
 * Atomically merges guest localStorage items into the authenticated customer's
 * server cart inside a transaction. Deduplicates variantId entries and caps
 * quantities at currently available stock and MAX_QTY_PER_ITEM.
 */
export async function mergeCart(userId, incomingItems = []) {
  const mergedIncoming = new Map();
  for (const item of incomingItems) {
    const key = item.variantId.toString();
    mergedIncoming.set(key, (mergedIncoming.get(key) || 0) + item.quantity);
  }

  return runCartMutation(userId, async (currentItems, dbSession) => {
    const items = currentItems.map((i) => ({ ...i }));
    let changed = false;

    for (const [variantId, qty] of mergedIncoming.entries()) {
      const variant = await ProductVariant.findById(variantId).session(dbSession).lean();
      if (!variant || !variant.isActive || variant.isArchived) {
        continue;
      }
      const product = await Product.findById(variant.productId).session(dbSession).lean();
      if (!product || !product.isActive || product.isArchived) {
        continue;
      }

      const available = Math.max(0, variant.stockQuantity - variant.reservedQuantity);
      if (available === 0) {
        continue;
      }

      const existing = items.find((i) => i.variantId.toString() === variantId);
      const desiredQty = Math.min(
        (existing ? existing.quantity : 0) + qty,
        available,
        MAX_QTY_PER_ITEM
      );

      if (existing) {
        if (existing.quantity !== desiredQty) {
          existing.quantity = desiredQty;
          changed = true;
        }
      } else {
        items.push({
          productId: product._id,
          variantId: variant._id,
          quantity: desiredQty,
          addedAt: new Date(),
        });
        changed = true;
      }
    }

    return changed ? items : null;
  });
}
