import mongoose from 'mongoose';

const rateLimitEntrySchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      maxlength: 256,
    },
    hits: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'hits must be a non-negative integer',
      },
    },
    resetAt: {
      type: Date,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: false,
    versionKey: false,
  }
);

// Background TTL cleanup for expired windows. Correctness does NOT depend on TTL
// deletion latency because increment() checks resetAt > now atomically.
rateLimitEntrySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimitEntry =
  mongoose.models.RateLimitEntry ||
  mongoose.model('RateLimitEntry', rateLimitEntrySchema, 'rate_limit_entries');
