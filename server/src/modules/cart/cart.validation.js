import { z } from 'zod';
import mongoose from 'mongoose';

const objectIdSchema = z
  .string()
  .refine((val) => mongoose.isValidObjectId(val), 'Invalid ObjectId');

const positiveIntQty = z
  .number()
  .int('quantity must be an integer')
  .min(1, 'quantity must be at least 1')
  .max(99, 'quantity cannot exceed 99 per line item');

export const addCartItemSchema = {
  body: z
    .object({
      variantId: objectIdSchema,
      quantity: positiveIntQty,
    })
    .strict(),
};

export const updateCartItemSchema = {
  params: z.object({ variantId: objectIdSchema }).strict(),
  body: z
    .object({
      quantity: z.number().int().min(0).max(99),
    })
    .strict(),
};

export const variantIdParamSchema = {
  params: z.object({ variantId: objectIdSchema }).strict(),
};

export const mergeCartSchema = {
  body: z
    .object({
      items: z
        .array(
          z
            .object({
              variantId: objectIdSchema,
              quantity: positiveIntQty,
            })
            .strict()
        )
        .max(50),
    })
    .strict(),
};
