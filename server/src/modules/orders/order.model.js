import mongoose from 'mongoose';

export const PAYMENT_METHODS = Object.freeze(['RAZORPAY', 'PAY_AT_STORE']);
export const ORDER_STATUSES = Object.freeze([
  'PENDING_PAYMENT',
  'CONFIRMED',
  'PACKING',
  'READY_FOR_PICKUP',
  'COLLECTED',
  'CANCELLED',
  'EXPIRED',
]);
export const PAYMENT_STATUSES = Object.freeze([
  'PENDING',
  'PAID',
  'FAILED',
  'REFUND_PENDING',
  'REFUNDED',
  'VOID',
]);
export const RESERVATION_STATUSES = Object.freeze([
  'RESERVED',
  'COMMITTED',
  'RELEASED',
  'EXPIRED',
]);
export const CANCELLED_BY_ACTORS = Object.freeze(['CUSTOMER', 'GUEST', 'ADMIN', 'SYSTEM']);

const orderItemSnapshotSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
    sku: { type: String, required: true },
    name: { type: String, required: true },
    variantLabel: { type: String, required: true },
    optionValues: { type: mongoose.Schema.Types.Mixed, default: {} },
    brandName: { type: String, required: true },
    categoryName: { type: String, required: true },
    imageUrl: { type: String, default: null },
    unitPricePaise: { type: Number, required: true, min: 1 },
    quantity: { type: Number, required: true, min: 1 },
    lineTotalPaise: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const taxSnapshotSchema = new mongoose.Schema(
  {
    mode: { type: String, enum: ['NONE', 'INCLUSIVE', 'EXCLUSIVE'], required: true },
    label: { type: String, required: true },
    rateBps: { type: Number, required: true, min: 0 },
    taxablePaise: { type: Number, required: true, min: 0 },
    taxPaise: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const customerSnapshotSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 160 },
    phone: { type: String, trim: true, maxlength: 20, default: null },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    orderNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    isGuestOrder: {
      type: Boolean,
      default: false,
      required: true,
    },
    guestAccessTokenHash: {
      type: String,
      default: undefined,
    },
    guestAccessExpiresAt: {
      type: Date,
      default: null,
    },
    customerSnapshot: {
      type: customerSnapshotSchema,
      required: true,
    },
    items: {
      type: [orderItemSnapshotSchema],
      required: true,
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length > 0,
        message: 'Order must contain at least one item',
      },
    },
    subtotalPaise: {
      type: Number,
      required: true,
      min: 1,
    },
    taxPaise: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    taxSnapshot: {
      type: taxSnapshotSchema,
      required: true,
    },
    discountPaise: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    totalPaise: {
      type: Number,
      required: true,
      min: 1,
    },
    paymentMethod: {
      type: String,
      enum: PAYMENT_METHODS,
      required: true,
    },
    orderStatus: {
      type: String,
      enum: ORDER_STATUSES,
      required: true,
    },
    paymentStatus: {
      type: String,
      enum: PAYMENT_STATUSES,
      required: true,
    },
    reservationStatus: {
      type: String,
      enum: RESERVATION_STATUSES,
      required: true,
    },
    reservationExpiresAt: {
      type: Date,
      required: true,
    },
    pickupCodeHash: {
      type: String,
      default: null,
      select: false,
    },
    pickupNotes: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    cancelledReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    cancelledBy: {
      type: String,
      enum: [...CANCELLED_BY_ACTORS, null],
      default: null,
    },
    readyForPickupAt: {
      type: Date,
      default: null,
    },
    collectedAt: {
      type: Date,
      default: null,
    },
    completedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    needsManualReview: {
      type: Boolean,
      default: false,
    },
    idempotencyScope: {
      type: String,
      default: undefined,
    },
    idempotencyKey: {
      type: String,
      default: undefined,
    },
    idempotencyRequestHash: {
      type: String,
      default: undefined,
    },
  },
  {
    timestamps: true,
    versionKey: 'version',
  }
);

orderSchema.index({ guestAccessTokenHash: 1 }, { unique: true, sparse: true });
orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ userId: 1, paymentMethod: 1, orderStatus: 1, reservationStatus: 1 });
orderSchema.index({ isGuestOrder: 1, 'customerSnapshot.email': 1, orderStatus: 1 });
orderSchema.index({ 'customerSnapshot.phone': 1, orderStatus: 1 });
orderSchema.index({ orderStatus: 1, createdAt: -1 });
orderSchema.index({ paymentStatus: 1, createdAt: -1 });
orderSchema.index({ reservationStatus: 1, reservationExpiresAt: 1 });
orderSchema.index(
  { idempotencyScope: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);

export const Order = mongoose.models.Order || mongoose.model('Order', orderSchema, 'orders');
