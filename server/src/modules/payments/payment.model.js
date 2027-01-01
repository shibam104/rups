import mongoose from 'mongoose';

export const PAYMENT_PROVIDERS = Object.freeze(['RAZORPAY', 'STORE']);
export const STORE_TENDER_METHODS = Object.freeze(['CASH', 'UPI', 'CARD']);
export const PAYMENT_RECORD_STATUSES = Object.freeze([
  'CREATED',
  'PENDING',
  'AUTHORIZED',
  'CAPTURED',
  'FAILED',
  'REFUND_PENDING',
  'REFUNDED',
]);
export const REFUND_STATUSES = Object.freeze([
  'NONE',
  'REQUESTED',
  'PROCESSING',
  'PROCESSED',
  'FAILED',
  'UNKNOWN_PENDING_RECONCILIATION',
]);
export const ORPHAN_REFUND_STATUSES = Object.freeze([
  'NONE',
  'PENDING_REVIEW',
  'REQUESTED',
  'PROCESSING',
  'PROCESSED',
  'FAILED',
  'UNKNOWN_PENDING_RECONCILIATION',
]);
export const INITIATION_STATUSES = Object.freeze([
  'IDLE',
  'INITIATING',
  'CREATED',
  'UNKNOWN_PENDING_RECONCILIATION',
  'FAILED',
]);

const paymentSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
    },
    provider: {
      type: String,
      enum: PAYMENT_PROVIDERS,
      required: true,
    },
    method: {
      type: String,
      required: true,
      trim: true,
      default: 'ONLINE',
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 1,
    },
    currency: {
      type: String,
      default: 'INR',
      required: true,
    },
    status: {
      type: String,
      enum: PAYMENT_RECORD_STATUSES,
      required: true,
    },
    razorpayOrderId: {
      type: String,
      default: undefined,
    },
    initiationStatus: {
      type: String,
      enum: INITIATION_STATUSES,
      default: 'IDLE',
    },
    initiationLeaseToken: {
      type: String,
      default: null,
    },
    initiationLeaseExpiresAt: {
      type: Date,
      default: null,
    },
    initiationAttemptCount: {
      type: Number,
      default: 0,
    },
    initiationLastError: {
      type: String,
      default: null,
    },
    // Preserves any provider order ID created after lease loss or in-flight expiry
    orphanProviderOrderIds: {
      type: [String],
      default: [],
    },
    // Captures provider payment events tied to orphanProviderOrderIds without overwriting accepted razorpayOrderId
    orphanPaymentDetails: {
      type: [
        new mongoose.Schema(
          {
            razorpayOrderId: { type: String, required: true },
            razorpayPaymentId: { type: String, required: true },
            amountPaise: { type: Number, required: true },
            currency: { type: String, required: true },
            method: { type: String, default: 'ONLINE' },
            status: { type: String, required: true },
            refundStatus: {
              type: String,
              enum: ORPHAN_REFUND_STATUSES,
              default: 'PENDING_REVIEW',
            },
            refundIdempotencyKey: { type: String, default: undefined },
            razorpayRefundId: { type: String, default: undefined },
            refundRequestedAt: { type: Date, default: null },
            refundRequestedBy: {
              type: mongoose.Schema.Types.ObjectId,
              ref: 'User',
              default: null,
            },
            refundReason: { type: String, default: null },
            refundAttemptCount: { type: Number, default: 0 },
            refundLastCheckedAt: { type: Date, default: null },
            refundProcessedAt: { type: Date, default: null },
            refundFailureReason: { type: String, default: null },
            capturedAt: { type: Date, default: null },
            recordedAt: { type: Date, default: Date.now },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    reconciliationLastCheckedAt: {
      type: Date,
      default: null,
    },
    authorizedAt: {
      type: Date,
      default: null,
    },
    razorpayPaymentId: {
      type: String,
      default: undefined,
    },
    razorpayRefundId: {
      type: String,
      default: undefined,
    },
    refundStatus: {
      type: String,
      enum: REFUND_STATUSES,
      default: 'NONE',
    },
    refundIdempotencyKey: {
      type: String,
      default: undefined,
    },
    refundRequestedAt: {
      type: Date,
      default: null,
    },
    refundRequestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    refundReason: {
      type: String,
      default: null,
    },
    refundAttemptCount: {
      type: Number,
      default: 0,
    },
    refundLastCheckedAt: {
      type: Date,
      default: null,
    },
    refundProcessedAt: {
      type: Date,
      default: null,
    },
    refundFailureReason: {
      type: String,
      default: null,
    },
    failureCode: {
      type: String,
      default: null,
    },
    failureDescription: {
      type: String,
      default: null,
    },
    capturedAt: {
      type: Date,
      default: null,
    },
    recordedBy: {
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

paymentSchema.index({ orderId: 1, createdAt: -1 });
paymentSchema.index({ razorpayOrderId: 1 }, { unique: true, sparse: true });
paymentSchema.index({ razorpayPaymentId: 1 }, { unique: true, sparse: true });
paymentSchema.index({ razorpayRefundId: 1 }, { unique: true, sparse: true });
paymentSchema.index({ refundIdempotencyKey: 1 }, { unique: true, sparse: true });
paymentSchema.index({ status: 1, createdAt: -1 });
paymentSchema.index({ refundStatus: 1, updatedAt: 1 });
paymentSchema.index({ initiationStatus: 1, initiationLeaseExpiresAt: 1 });
paymentSchema.index(
  { 'orphanPaymentDetails.razorpayRefundId': 1 },
  { unique: true, sparse: true }
);
paymentSchema.index(
  { 'orphanPaymentDetails.refundIdempotencyKey': 1 },
  { unique: true, sparse: true }
);
paymentSchema.index({ 'orphanPaymentDetails.refundStatus': 1, updatedAt: 1 });

export const Payment =
  mongoose.models.Payment || mongoose.model('Payment', paymentSchema, 'payments');
