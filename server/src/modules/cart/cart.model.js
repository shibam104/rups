import mongoose from 'mongoose';

const cartItemSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
    },
    variantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ProductVariant',
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (v) => Number.isSafeInteger(v) && v >= 1,
        message: 'quantity must be a positive safe integer',
      },
    },
    addedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

// Intentionally stores NO prices — prices are always hydrated/recomputed from product_variants.
const cartSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    items: {
      type: [cartItemSchema],
      default: [],
    },
    // Monotonic version incremented on every mutation so checkout clears the cart
    // ONLY if it has not changed since the checkout snapshot was read.
    cartVersion: {
      type: Number,
      required: true,
      default: 0,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const Cart = mongoose.models.Cart || mongoose.model('Cart', cartSchema, 'carts');
