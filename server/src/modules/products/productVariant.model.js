import mongoose from 'mongoose';
import { productImageSchema } from './product.model.js';

const productVariantSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
    },
    sku: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      maxlength: 64,
    },
    label: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    optionValues: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    optionKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    swatchHex: {
      type: String,
      trim: true,
      default: null,
    },
    pricePaise: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'pricePaise must be an integer',
      },
    },
    mrpPaise: {
      type: Number,
      default: null,
      validate: {
        validator(value) {
          if (value === null || value === undefined) return true;
          if (!Number.isInteger(value)) return false;
          // In query-level updates (findByIdAndUpdate + runValidators), `this` is a Query,
          // so `this.pricePaise` is undefined. Cross-field validation runs in updateVariant()
          // and against the update payload when pricePaise is present.
          if (typeof this?.getUpdate === 'function') {
            const update = this.getUpdate() || {};
            const price = update.$set?.pricePaise ?? update.pricePaise;
            if (typeof price === 'number') {
              return value >= price;
            }
            return true;
          }
          return value >= this.pricePaise;
        },
        message: 'mrpPaise must be an integer greater than or equal to pricePaise',
      },
    },
    images: {
      type: [productImageSchema],
      default: [],
    },
    stockQuantity: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'stockQuantity must be an integer',
      },
    },
    reservedQuantity: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator(value) {
          return Number.isInteger(value) && value <= this.stockQuantity;
        },
        message: 'reservedQuantity must be an integer between 0 and stockQuantity',
      },
    },
    lowStockThreshold: {
      type: Number,
      required: true,
      default: 5,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'lowStockThreshold must be an integer',
      },
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

productVariantSchema.index({ productId: 1, optionKey: 1 }, { unique: true });
productVariantSchema.index({ productId: 1, isActive: 1, isArchived: 1, pricePaise: 1 });
productVariantSchema.index({ isActive: 1, isArchived: 1, pricePaise: 1 });
productVariantSchema.index({ stockQuantity: 1, reservedQuantity: 1, lowStockThreshold: 1 });

export const ProductVariant =
  mongoose.models.ProductVariant ||
  mongoose.model('ProductVariant', productVariantSchema, 'product_variants');
