import mongoose from 'mongoose';

export const INVENTORY_TRANSACTION_TYPES = Object.freeze([
  'RESERVE',
  'RELEASE',
  'EXPIRE_RELEASE',
  'COMMIT_SALE',
  'RESTOCK',
  'ADJUST_IN',
  'ADJUST_OUT',
  'RETURN_RESTOCK',
  'INITIAL_STOCK',
]);

export const MANUAL_ADJUSTMENT_TYPES = Object.freeze([
  'INITIAL_STOCK',
  'RESTOCK',
  'ADJUST_IN',
  'ADJUST_OUT',
]);

const inventoryTransactionSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
    },
    variantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ProductVariant',
      required: true,
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
    },
    type: {
      type: String,
      enum: INVENTORY_TRANSACTION_TYPES,
      required: true,
    },
    stockDelta: {
      type: Number,
      required: true,
      validate: {
        validator: (v) => Number.isSafeInteger(v),
        message: 'stockDelta must be a safe integer',
      },
    },
    reservedDelta: {
      type: Number,
      required: true,
      validate: {
        validator: (v) => Number.isSafeInteger(v),
        message: 'reservedDelta must be a safe integer',
      },
    },
    stockAfter: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: (v) => Number.isSafeInteger(v),
        message: 'stockAfter must be a non-negative safe integer',
      },
    },
    reservedAfter: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator(v) {
          return Number.isSafeInteger(v) && v <= this.stockAfter;
        },
        message: 'reservedAfter must be a safe integer between 0 and stockAfter',
      },
    },
    reason: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 500,
    },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Documented indexes
inventoryTransactionSchema.index({ variantId: 1, createdAt: -1 });
inventoryTransactionSchema.index({ productId: 1, createdAt: -1 });
inventoryTransactionSchema.index({ orderId: 1, type: 1 });
inventoryTransactionSchema.index({ type: 1, createdAt: -1 });

// Enforce at DB level that INITIAL_STOCK can exist at most once per variant
inventoryTransactionSchema.index(
  { variantId: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: { type: 'INITIAL_STOCK' },
  }
);

// Append-only immutability guards (application-level Mongoose model APIs).
// Note: these guards do not prevent direct native MongoDB collection access.
const LEDGER_IMMUTABLE_ERROR =
  'inventory_transactions is an append-only ledger and cannot be modified or deleted';

function blockLedgerMutation() {
  throw new Error(LEDGER_IMMUTABLE_ERROR);
}

// 1. Document middleware: allow new inserts, block updates to existing documents and doc.deleteOne()
inventoryTransactionSchema.pre('save', { document: true, query: false }, function guardSave() {
  if (!this.isNew) {
    throw new Error(LEDGER_IMMUTABLE_ERROR);
  }
});

inventoryTransactionSchema.pre(
  'deleteOne',
  { document: true, query: false },
  blockLedgerMutation
);

// 2. Query middleware: block all query-level update, replace, and delete operations
const BLOCKED_QUERY_OPS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];

for (const op of BLOCKED_QUERY_OPS) {
  inventoryTransactionSchema.pre(op, { query: true, document: false }, blockLedgerMutation);
}

// 3. Model-level bulkWrite middleware: allow insertOne only, reject update/replace/delete ops.
// Mongoose 9 removed the `next()` callback from pre-hooks; throwing aborts the operation.
const BLOCKED_BULK_OPS = ['updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany'];

inventoryTransactionSchema.pre('bulkWrite', function guardBulkWrite(ops) {
  if (Array.isArray(ops)) {
    const hasDisallowedOp = ops.some(
      (op) => op && typeof op === 'object' && BLOCKED_BULK_OPS.some((key) => key in op)
    );
    if (hasDisallowedOp) {
      throw new Error(LEDGER_IMMUTABLE_ERROR);
    }
  }
});

export const InventoryTransaction =
  mongoose.models.InventoryTransaction ||
  mongoose.model('InventoryTransaction', inventoryTransactionSchema, 'inventory_transactions');
