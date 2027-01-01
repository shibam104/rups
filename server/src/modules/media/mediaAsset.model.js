import mongoose from 'mongoose';

export const MEDIA_ASSET_STATUSES = Object.freeze(['AVAILABLE', 'DELETING']);
export const MEDIA_ASSET_PURPOSES = Object.freeze(['products', 'categories', 'brands']);
export const MEDIA_ASSET_ENVIRONMENTS = Object.freeze(['dev', 'staging', 'prod']);
export const MEDIA_ASSET_FORMATS = Object.freeze(['jpeg', 'png', 'webp']);

const mediaAssetSchema = new mongoose.Schema(
  {
    publicId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 300,
    },
    url: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    purpose: {
      type: String,
      enum: MEDIA_ASSET_PURPOSES,
      required: true,
    },
    environment: {
      type: String,
      enum: MEDIA_ASSET_ENVIRONMENTS,
      required: true,
    },
    format: {
      type: String,
      enum: MEDIA_ASSET_FORMATS,
      required: true,
    },
    width: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'width must be a positive integer',
      },
    },
    height: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'height must be a positive integer',
      },
    },
    bytes: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'bytes must be a positive integer',
      },
    },
    status: {
      type: String,
      enum: MEDIA_ASSET_STATUSES,
      default: 'AVAILABLE',
      required: true,
    },
    deleteToken: {
      type: String,
      default: null,
    },
    deleteClaimedAt: {
      type: Date,
      default: null,
    },
    deleteLeaseExpiresAt: {
      type: Date,
      default: null,
    },
    deleteAttemptCount: {
      type: Number,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'deleteAttemptCount must be a non-negative integer',
      },
    },
    deleteNextRetryAt: {
      type: Date,
      default: null,
    },
    deleteLastErrorCode: {
      type: String,
      default: null,
      maxlength: 80,
    },
    deleteLastErrorMessage: {
      type: String,
      default: null,
      maxlength: 300,
    },
    deleteLastOutcomeAmbiguous: {
      type: Boolean,
      default: false,
    },
    deleteNeedsManualReview: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

mediaAssetSchema.index({ status: 1, updatedAt: 1 });
mediaAssetSchema.index({ environment: 1, purpose: 1, createdAt: -1 });
mediaAssetSchema.index({ environment: 1, createdAt: -1, _id: -1 });
mediaAssetSchema.index({ environment: 1, status: 1, createdAt: -1, _id: -1 });
mediaAssetSchema.index({ environment: 1, purpose: 1, status: 1, createdAt: -1, _id: -1 });
mediaAssetSchema.index({
  status: 1,
  deleteNeedsManualReview: 1,
  deleteLeaseExpiresAt: 1,
  deleteNextRetryAt: 1,
});

export const MediaAsset =
  mongoose.models.MediaAsset ||
  mongoose.model('MediaAsset', mediaAssetSchema, 'media_assets');
