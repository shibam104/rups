import mongoose from 'mongoose';

export const NOTIFICATION_EVENT_TYPES = Object.freeze([
  'ORDER_CONFIRMED_ONLINE',
  'ORDER_CONFIRMED_PAY_AT_STORE',
  'PAYMENT_SUCCEEDED',
  'PAYMENT_FAILED',
  'ORDER_CANCELLED',
  'ORDER_READY_FOR_PICKUP',
  'ORDER_COLLECTED',
  'REFUND_INITIATED',
  'REFUND_COMPLETED',
  'REFUND_FAILED',
]);

export const NOTIFICATION_STATUSES = Object.freeze([
  'PENDING',
  'PROCESSING',
  'SENT',
  'RETRY_PENDING',
  'FAILED',
  'CANCELLED',
]);

const notificationSchema = new mongoose.Schema(
  {
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 240,
    },
    eventType: {
      type: String,
      enum: NOTIFICATION_EVENT_TYPES,
      required: true,
    },
    recipientEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
    },
    paymentRef: {
      type: String,
      default: null,
      maxlength: 120,
    },
    refundRef: {
      type: String,
      default: null,
      maxlength: 120,
    },
    isOrphanRefund: {
      type: Boolean,
      default: false,
    },
    // Minimal sanitized server-derived template context (never guest tokens, secrets, or raw provider payloads)
    templateData: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
      default: {},
    },
    status: {
      type: String,
      enum: NOTIFICATION_STATUSES,
      required: true,
      default: 'PENDING',
    },
    attemptCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      required: true,
      default: 5,
      min: 1,
    },
    nextRetryAt: {
      type: Date,
      default: Date.now,
    },
    leaseToken: {
      type: String,
      default: null,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
    },
    lastErrorCode: {
      type: String,
      default: null,
      maxlength: 100,
    },
    lastErrorMessage: {
      type: String,
      default: null,
      maxlength: 400,
    },
    lastOutcomeAmbiguous: {
      type: Boolean,
      default: false,
    },
    provider: {
      type: String,
      required: true,
      default: 'resend',
      maxlength: 50,
    },
    providerMessageId: {
      type: String,
      default: null,
      maxlength: 200,
    },
    sentAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

notificationSchema.index({ idempotencyKey: 1 }, { unique: true });
notificationSchema.index({ status: 1, nextRetryAt: 1 });
notificationSchema.index({ status: 1, leaseExpiresAt: 1 });
notificationSchema.index({ orderId: 1, createdAt: -1 });

export const Notification =
  mongoose.models.Notification ||
  mongoose.model('Notification', notificationSchema, 'notifications');
