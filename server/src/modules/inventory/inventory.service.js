import mongoose from 'mongoose';
import { AppError } from '../../utils/AppError.js';
import { ProductVariant } from '../products/productVariant.model.js';
import { Product } from '../products/product.model.js';
import { InventoryTransaction } from './inventoryTransaction.model.js';

function formatLedgerEntry(doc) {
  return {
    id: doc._id.toString(),
    productId: doc.productId.toString(),
    variantId: doc.variantId.toString(),
    orderId: doc.orderId ? doc.orderId.toString() : null,
    type: doc.type,
    stockDelta: doc.stockDelta,
    reservedDelta: doc.reservedDelta,
    stockAfter: doc.stockAfter,
    reservedAfter: doc.reservedAfter,
    reason: doc.reason,
    performedBy: doc.performedBy ? doc.performedBy.toString() : null,
    createdAt: doc.createdAt,
  };
}

function formatVariantStock(variant) {
  return {
    variantId: variant._id.toString(),
    productId: variant.productId.toString(),
    sku: variant.sku,
    label: variant.label,
    stockQuantity: variant.stockQuantity,
    reservedQuantity: variant.reservedQuantity,
    availableQuantity: variant.stockQuantity - variant.reservedQuantity,
    lowStockThreshold: variant.lowStockThreshold,
  };
}

function mapDuplicateInitialStock(err) {
  if (err?.code === 11000 && err?.keyPattern?.variantId && err?.keyPattern?.type) {
    return new AppError(
      'INITIAL_STOCK_ALREADY_SET',
      'Initial stock has already been recorded for this variant',
      409
    );
  }
  return err;
}

/**
 * Performs an atomic, transactional manual stock adjustment on a product variant
 * and appends exactly one immutable inventory_transactions ledger record.
 *
 * Notice: `productId` and all deltas/balances are strictly derived server-side.
 * Zero client-provided delta/balance/actor values are accepted.
 */
export async function adjustStock({ variantId, type, quantity, reason }, adminUserId) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new AppError('INVALID_QUANTITY', 'Adjustment quantity must be a positive integer', 422);
  }

  const dbSession = await mongoose.startSession();
  let result;

  try {
    await dbSession.withTransaction(async () => {
      let updatedVariant = null;
      let stockDelta = 0;

      if (type === 'INITIAL_STOCK') {
        updatedVariant = await ProductVariant.findOneAndUpdate(
          { _id: variantId, stockQuantity: 0, reservedQuantity: 0 },
          { $inc: { stockQuantity: quantity } },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!updatedVariant) {
          const exists = await ProductVariant.findById(variantId)
            .select('_id stockQuantity reservedQuantity')
            .session(dbSession)
            .lean();
          if (!exists) {
            throw new AppError('VARIANT_NOT_FOUND', 'Product variant not found', 404);
          }
          throw new AppError(
            'INITIAL_STOCK_ALREADY_SET',
            'Initial stock can only be set once on a variant with zero stock and no prior history',
            409
          );
        }

        // Guard against variants that previously had stock history and were adjusted back to 0
        const priorHistory = await InventoryTransaction.exists({ variantId }).session(dbSession);
        if (priorHistory) {
          throw new AppError(
            'INITIAL_STOCK_ALREADY_SET',
            'Initial stock cannot be applied to a variant that already has inventory history',
            409
          );
        }

        stockDelta = quantity;
      } else if (type === 'RESTOCK' || type === 'ADJUST_IN') {
        updatedVariant = await ProductVariant.findOneAndUpdate(
          { _id: variantId },
          { $inc: { stockQuantity: quantity } },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!updatedVariant) {
          throw new AppError('VARIANT_NOT_FOUND', 'Product variant not found', 404);
        }

        stockDelta = quantity;
      } else if (type === 'ADJUST_OUT') {
        // Atomic conditional guard: physical stock can never drop below reservedQuantity
        updatedVariant = await ProductVariant.findOneAndUpdate(
          {
            _id: variantId,
            $expr: {
              $gte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, quantity],
            },
          },
          { $inc: { stockQuantity: -quantity } },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!updatedVariant) {
          const existing = await ProductVariant.findById(variantId)
            .select('_id stockQuantity reservedQuantity')
            .session(dbSession)
            .lean();
          if (!existing) {
            throw new AppError('VARIANT_NOT_FOUND', 'Product variant not found', 404);
          }
          throw new AppError(
            'INSUFFICIENT_UNRESERVED_STOCK',
            'Stock adjustment would reduce physical stock below reserved quantity',
            409,
            [
              {
                variantId: existing._id.toString(),
                stockQuantity: existing.stockQuantity,
                reservedQuantity: existing.reservedQuantity,
                availableQuantity: existing.stockQuantity - existing.reservedQuantity,
                requested: quantity,
              },
            ]
          );
        }

        stockDelta = -quantity;
      } else {
        throw new AppError(
          'INVALID_ADJUSTMENT_TYPE',
          `Unsupported manual adjustment type "${type}"`,
          400
        );
      }

      if (!Number.isSafeInteger(updatedVariant.stockQuantity)) {
        throw new AppError(
          'STOCK_OVERFLOW',
          'Resulting stock quantity exceeds safe integer bounds',
          409
        );
      }

      const [ledgerEntry] = await InventoryTransaction.create(
        [
          {
            productId: updatedVariant.productId,
            variantId: updatedVariant._id,
            orderId: null,
            type,
            stockDelta,
            reservedDelta: 0,
            stockAfter: updatedVariant.stockQuantity,
            reservedAfter: updatedVariant.reservedQuantity,
            reason,
            performedBy: adminUserId,
          },
        ],
        { session: dbSession }
      );

      result = {
        variant: formatVariantStock(updatedVariant),
        transaction: formatLedgerEntry(ledgerEntry),
      };
    });
  } catch (err) {
    throw mapDuplicateInitialStock(err);
  } finally {
    await dbSession.endSession();
  }

  return result;
}

export async function getVariantHistory({ variantId, page = 1, limit = 20, type } = {}) {
  const variantExists = await ProductVariant.exists({ _id: variantId });
  if (!variantExists) {
    throw new AppError('VARIANT_NOT_FOUND', 'Product variant not found', 404);
  }

  return listTransactions({ variantId, type, page, limit });
}

export async function listTransactions({ variantId, productId, orderId, type, page = 1, limit = 20 } = {}) {
  const filter = {};
  if (variantId) filter.variantId = variantId;
  if (productId) filter.productId = productId;
  if (orderId) filter.orderId = orderId;
  if (type) filter.type = type;

  const skip = (page - 1) * limit;
  const [docs, total] = await Promise.all([
    InventoryTransaction.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    InventoryTransaction.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    items: docs.map(formatLedgerEntry),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    },
  };
}

function buildLowStockBasePipeline() {
  return [
    {
      $match: {
        isActive: true,
        isArchived: false,
        $expr: {
          $lte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, '$lowStockThreshold'],
        },
      },
    },
    {
      $lookup: {
        from: 'products',
        localField: 'productId',
        foreignField: '_id',
        pipeline: [{ $project: { name: 1, slug: 1, isActive: 1, isArchived: 1 } }],
        as: 'productDoc',
      },
    },
    { $unwind: '$productDoc' },
    {
      $match: {
        'productDoc.isActive': true,
        'productDoc.isArchived': false,
      },
    },
  ];
}

/**
 * Counts active, non-archived variants (belonging to active, non-archived parent products)
 * where derived availableQuantity (stockQuantity - reservedQuantity) <= lowStockThreshold.
 */
export async function countLowStockVariants() {
  const [result] = await ProductVariant.aggregate([
    ...buildLowStockBasePipeline(),
    { $count: 'total' },
  ]);
  return result?.total ?? 0;
}

/**
 * Returns active, non-archived variants (belonging to active, non-archived parent products)
 * where derived availableQuantity (stockQuantity - reservedQuantity) <= lowStockThreshold.
 */
export async function listLowStockVariants({ page = 1, limit = 20 } = {}) {
  const skip = (page - 1) * limit;

  const [aggResult] = await ProductVariant.aggregate([
    ...buildLowStockBasePipeline(),
    {
      $addFields: {
        availableQuantity: { $subtract: ['$stockQuantity', '$reservedQuantity'] },
      },
    },
    { $sort: { availableQuantity: 1, sku: 1, _id: 1 } },
    {
      $facet: {
        metadata: [{ $count: 'total' }],
        items: [{ $skip: skip }, { $limit: limit }],
      },
    },
  ]);

  const total = aggResult?.metadata?.[0]?.total ?? 0;
  const totalPages = Math.ceil(total / limit) || 1;
  const items = (aggResult?.items || []).map((v) => ({
    variantId: v._id.toString(),
    productId: v.productId.toString(),
    productName: v.productDoc.name,
    productSlug: v.productDoc.slug,
    sku: v.sku,
    label: v.label,
    stockQuantity: v.stockQuantity,
    reservedQuantity: v.reservedQuantity,
    availableQuantity: v.availableQuantity,
    lowStockThreshold: v.lowStockThreshold,
  }));

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    },
  };
}

function sortItemsByVariantId(items) {
  return [...items].sort((a, b) => a.variantId.toString().localeCompare(b.variantId.toString()));
}

/**
 * Atomically reserves variant stock inside an active MongoDB transaction.
 * Sorts items by variantId to avoid lock-ordering conflicts and appends RESERVE ledger entries.
 */
export async function reserveVariants(
  items,
  { orderId, reason = 'ORDER_RESERVATION', performedBy = null },
  dbSession
) {
  const sorted = sortItemsByVariantId(items);
  const ledgerDocs = [];

  for (const item of sorted) {
    const updated = await ProductVariant.findOneAndUpdate(
      {
        _id: item.variantId,
        isActive: true,
        isArchived: false,
        $expr: {
          $gte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, item.quantity],
        },
      },
      { $inc: { reservedQuantity: item.quantity } },
      { returnDocument: 'after', session: dbSession }
    ).lean();

    if (!updated) {
      const existing = await ProductVariant.findById(item.variantId)
        .select('_id stockQuantity reservedQuantity isActive isArchived sku')
        .session(dbSession)
        .lean();

      if (!existing || !existing.isActive || existing.isArchived) {
        throw new AppError(
          'VARIANT_UNAVAILABLE',
          'One or more selected variants are unavailable',
          409,
          [{ variantId: item.variantId.toString() }]
        );
      }

      throw new AppError(
        'INSUFFICIENT_STOCK',
        `Insufficient stock for variant ${existing.sku}`,
        409,
        [
          {
            variantId: existing._id.toString(),
            requested: item.quantity,
            available: Math.max(0, existing.stockQuantity - existing.reservedQuantity),
          },
        ]
      );
    }

    ledgerDocs.push({
      productId: updated.productId,
      variantId: updated._id,
      orderId,
      type: 'RESERVE',
      stockDelta: 0,
      reservedDelta: item.quantity,
      stockAfter: updated.stockQuantity,
      reservedAfter: updated.reservedQuantity,
      reason,
      performedBy,
    });
  }

  for (const doc of ledgerDocs) {
    await InventoryTransaction.create([doc], { session: dbSession });
  }
}

/**
 * Atomically releases reserved variant stock inside an active MongoDB transaction.
 * Supports RELEASE (cancellation) and EXPIRE_RELEASE (reservation expiry / no-show).
 */
export async function releaseVariants(
  items,
  { orderId, type = 'RELEASE', reason = 'ORDER_RELEASE', performedBy = null },
  dbSession
) {
  if (type !== 'RELEASE' && type !== 'EXPIRE_RELEASE') {
    throw new AppError('INVALID_RELEASE_TYPE', `Invalid release ledger type "${type}"`, 400);
  }

  const sorted = sortItemsByVariantId(items);
  const ledgerDocs = [];

  for (const item of sorted) {
    const updated = await ProductVariant.findOneAndUpdate(
      {
        _id: item.variantId,
        reservedQuantity: { $gte: item.quantity },
      },
      { $inc: { reservedQuantity: -item.quantity } },
      { returnDocument: 'after', session: dbSession }
    ).lean();

    if (!updated) {
      throw new AppError(
        'INVALID_RESERVATION_STATE',
        `Cannot release reservation for variant ${item.variantId}`,
        409
      );
    }

    ledgerDocs.push({
      productId: updated.productId,
      variantId: updated._id,
      orderId,
      type,
      stockDelta: 0,
      reservedDelta: -item.quantity,
      stockAfter: updated.stockQuantity,
      reservedAfter: updated.reservedQuantity,
      reason,
      performedBy,
    });
  }

  for (const doc of ledgerDocs) {
    await InventoryTransaction.create([doc], { session: dbSession });
  }
}

/**
 * Atomically commits previously reserved stock as sold (decrements both stockQuantity
 * and reservedQuantity) inside an active MongoDB transaction.
 */
export async function commitVariants(
  items,
  { orderId, reason = 'ORDER_COMMIT_SALE', performedBy = null },
  dbSession
) {
  const sorted = sortItemsByVariantId(items);
  const ledgerDocs = [];

  for (const item of sorted) {
    const updated = await ProductVariant.findOneAndUpdate(
      {
        _id: item.variantId,
        stockQuantity: { $gte: item.quantity },
        reservedQuantity: { $gte: item.quantity },
      },
      { $inc: { stockQuantity: -item.quantity, reservedQuantity: -item.quantity } },
      { returnDocument: 'after', session: dbSession }
    ).lean();

    if (!updated) {
      throw new AppError(
        'INVALID_RESERVATION_STATE',
        `Cannot commit sale for variant ${item.variantId}`,
        409
      );
    }

    ledgerDocs.push({
      productId: updated.productId,
      variantId: updated._id,
      orderId,
      type: 'COMMIT_SALE',
      stockDelta: -item.quantity,
      reservedDelta: -item.quantity,
      stockAfter: updated.stockQuantity,
      reservedAfter: updated.reservedQuantity,
      reason,
      performedBy,
    });
  }

  for (const doc of ledgerDocs) {
    await InventoryTransaction.create([doc], { session: dbSession });
  }
}

/**
 * Atomically checks unreserved stock and deducts stockQuantity directly for an
 * approved late-payment-after-expiry reallocation inside an active MongoDB transaction.
 * Does NOT decrement reservedQuantity because the prior reservation already expired.
 * Appends COMMIT_SALE ledger entries with stockDelta: -qty and reservedDelta: 0.
 */
export async function reallocateAndCommitVariants(
  items,
  { orderId, reason = 'LATE_PAYMENT_REALLOCATED', performedBy = null },
  dbSession
) {
  const sorted = sortItemsByVariantId(items);
  const ledgerDocs = [];

  for (const item of sorted) {
    const updated = await ProductVariant.findOneAndUpdate(
      {
        _id: item.variantId,
        isActive: true,
        isArchived: false,
        $expr: {
          $gte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, item.quantity],
        },
      },
      { $inc: { stockQuantity: -item.quantity } },
      { returnDocument: 'after', session: dbSession }
    ).lean();

    if (!updated) {
      const existing = await ProductVariant.findById(item.variantId)
        .select('_id stockQuantity reservedQuantity isActive isArchived sku')
        .session(dbSession)
        .lean();

      if (!existing || !existing.isActive || existing.isArchived) {
        throw new AppError(
          'VARIANT_UNAVAILABLE',
          'Variant is no longer active or available for late-payment reallocation',
          409
        );
      }

      throw new AppError(
        'INSUFFICIENT_STOCK',
        `Insufficient unreserved stock for late-payment reallocation (${existing.sku})`,
        409
      );
    }

    ledgerDocs.push({
      productId: updated.productId,
      variantId: updated._id,
      orderId,
      type: 'COMMIT_SALE',
      stockDelta: -item.quantity,
      reservedDelta: 0,
      stockAfter: updated.stockQuantity,
      reservedAfter: updated.reservedQuantity,
      reason,
      performedBy,
    });
  }

  for (const doc of ledgerDocs) {
    await InventoryTransaction.create([doc], { session: dbSession });
  }
}
