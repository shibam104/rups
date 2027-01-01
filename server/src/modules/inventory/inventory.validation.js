import { z } from 'zod';
import mongoose from 'mongoose';
import {
  INVENTORY_TRANSACTION_TYPES,
  MANUAL_ADJUSTMENT_TYPES,
} from './inventoryTransaction.model.js';

const objectIdSchema = z
  .string()
  .refine((val) => mongoose.isValidObjectId(val), 'Invalid ObjectId');

const safePositiveIntSchema = z
  .number({ error: 'quantity must be a number' })
  .int('quantity must be an integer')
  .positive('quantity must be greater than zero')
  .refine((v) => Number.isSafeInteger(v), 'quantity must be a safe integer');

export const adjustStockSchema = {
  body: z
    .object({
      variantId: objectIdSchema,
      type: z.enum(MANUAL_ADJUSTMENT_TYPES),
      quantity: safePositiveIntSchema,
      reason: z.string().trim().min(2, 'reason must be at least 2 characters').max(500),
    })
    .strict(),
};

export const variantHistorySchema = {
  params: z.object({ variantId: objectIdSchema }).strict(),
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      type: z.enum(INVENTORY_TRANSACTION_TYPES).optional(),
    })
    .strict(),
};

export const listTransactionsSchema = {
  query: z
    .object({
      variantId: objectIdSchema.optional(),
      productId: objectIdSchema.optional(),
      orderId: objectIdSchema.optional(),
      type: z.enum(INVENTORY_TRANSACTION_TYPES).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

export const lowStockSchema = {
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};
