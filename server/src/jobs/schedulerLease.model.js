import mongoose from 'mongoose';

const schedulerLeaseSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      required: true,
      maxlength: 120,
    },
    ownerId: {
      type: String,
      default: null,
      maxlength: 200,
    },
    leaseToken: {
      type: String,
      default: null,
      maxlength: 120,
    },
    acquiredAt: {
      type: Date,
      default: null,
    },
    renewedAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(0),
    },
  },
  {
    timestamps: false,
    versionKey: false,
  }
);

// Non-TTL index for diagnostics and lease-expiry inspection.
schedulerLeaseSchema.index({ expiresAt: 1 });

export const SchedulerLease =
  mongoose.models.SchedulerLease ||
  mongoose.model('SchedulerLease', schedulerLeaseSchema, 'scheduler_leases');
