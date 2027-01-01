import mongoose from 'mongoose';

export const TAX_MODES = Object.freeze(['NONE', 'INCLUSIVE', 'EXCLUSIVE']);

const storeSettingSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: 'default',
    },
    onlineReservationTtlMinutes: {
      type: Number,
      required: true,
      min: 5,
      max: 120,
      default: 15,
    },
    pickupReservationTtlHours: {
      type: Number,
      required: true,
      min: 1,
      max: 168,
      default: 24,
    },
    taxMode: {
      type: String,
      enum: TAX_MODES,
      default: 'NONE',
      required: true,
    },
    taxLabel: {
      type: String,
      trim: true,
      maxlength: 40,
      default: 'Tax',
    },
    defaultTaxRateBps: {
      type: Number,
      min: 0,
      max: 10000,
      default: 0,
    },
    maxActiveGuestPickupOrders: {
      type: Number,
      required: true,
      min: 1,
      max: 20,
      default: 2,
    },
    maxActiveCustomerPickupOrders: {
      type: Number,
      required: true,
      min: 1,
      max: 20,
      default: 2,
    },
    updatedBy: {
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

export const StoreSetting =
  mongoose.models.StoreSetting ||
  mongoose.model('StoreSetting', storeSettingSchema, 'store_settings');
