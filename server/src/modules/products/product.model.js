import mongoose from 'mongoose';

export const productImageSchema = new mongoose.Schema(
  {
    url: { type: String, required: true, trim: true, maxlength: 1000 },
    publicId: { type: String, required: true, trim: true, maxlength: 300 },
    alt: { type: String, trim: true, maxlength: 200, default: '' },
    isPrimary: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 0 },
  },
  { _id: false }
);

const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 180,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 4000,
    },
    categoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Category',
      required: true,
    },
    brandId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Brand',
      required: true,
    },
    hasVariants: {
      type: Boolean,
      default: false,
      required: true,
    },
    optionNames: {
      type: [String],
      default: [],
    },
    defaultVariantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ProductVariant',
      default: null,
    },
    images: {
      type: [productImageSchema],
      default: [],
    },
    attributes: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    taxClass: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 40,
      default: 'DEFAULT',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
    // Internal concurrency lock counter used inside transactions to prevent write-skew races.
    // Never exposed in API responses.
    _lockVersion: {
      type: Number,
      default: 0,
      select: false,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

productSchema.index({ categoryId: 1, isActive: 1, isArchived: 1 });
productSchema.index({ brandId: 1, isActive: 1, isArchived: 1 });
productSchema.index({ isActive: 1, isArchived: 1, createdAt: -1 });
productSchema.index({ name: 'text', description: 'text' });

export const Product =
  mongoose.models.Product || mongoose.model('Product', productSchema, 'products');
