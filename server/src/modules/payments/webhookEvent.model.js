import mongoose from 'mongoose';

export const WEBHOOK_EVENT_STATUSES = Object.freeze([
  'RECEIVED',
  'PROCESSING',
  'PROCESSED',
  'IGNORED',
  'RETRYABLE_FAILED',
  'DEAD_LETTER',
]);

const webhookEventSchema = new mongoose.Schema(
  {
    provider: {
      type: String,
      required: true,
      default: 'RAZORPAY',
      enum: ['RAZORPAY'],
    },
    eventId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    razorpayOrderId: {
      type: String,
      default: null,
    },
    razorpayPaymentId: {
      type: String,
      default: null,
    },
    razorpayRefundId: {
      type: String,
      default: undefined,
    },
    // Minimal sanitized subset required for processing, retry, and audit (no secrets/raw headers/cards)
    payloadSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    processingStatus: {
      type: String,
      enum: WEBHOOK_EVENT_STATUSES,
      required: true,
      default: 'RECEIVED',
    },
    attemptCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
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
    nextRetryAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
      default: null,
      maxlength: 500,
    },
    processedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
webhookEventSchema.index({ processingStatus: 1, leaseExpiresAt: 1 });
webhookEventSchema.index({ processingStatus: 1, nextRetryAt: 1 });
webhookEventSchema.index({ razorpayOrderId: 1 });
webhookEventSchema.index({ razorpayRefundId: 1 }, { sparse: true });

export const WebhookEvent =
  mongoose.models.WebhookEvent ||
  mongoose.model('WebhookEvent', webhookEventSchema, 'webhook_events');
