import { z } from 'zod';
import mongoose from 'mongoose';
import {
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} from './order.model.js';
import { STORE_TENDER_METHODS } from '../payments/payment.model.js';

const objectIdSchema = z
  .string()
  .refine((val) => mongoose.isValidObjectId(val), 'Invalid ObjectId');

const itemSchema = z
  .object({
    variantId: objectIdSchema,
    quantity: z.number().int().min(1).max(99),
  })
  .strict();

const guestContactSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    email: z.string().trim().toLowerCase().email().max(160),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9]{10,15}$/, 'Phone number must be 10 to 15 digits (optional leading +)'),
  })
  .strict();

export const createOrderSchema = {
  body: z
    .object({
      paymentMethod: z.enum(PAYMENT_METHODS),
      pickupNotes: z.string().trim().max(500).nullable().optional(),
      items: z.array(itemSchema).min(1).max(50).optional(),
      guest: guestContactSchema.optional(),
    })
    .strict(),
};

export const orderIdParamSchema = {
  params: z.object({ orderId: objectIdSchema }).strict(),
};

export const listMyOrdersSchema = {
  query: z
    .object({
      orderStatus: z.enum(ORDER_STATUSES).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

export const guestLookupSchema = {
  query: z
    .object({
      orderNumber: z.string().trim().min(5).max(60),
    })
    .strict(),
};

export const guestCancelSchema = {
  body: z
    .object({
      orderNumber: z.string().trim().min(5).max(60),
      token: z.string().trim().min(16).max(200).optional(),
      reason: z.string().trim().max(500).optional(),
    })
    .strict(),
};

export const customerCancelSchema = {
  params: z.object({ orderId: objectIdSchema }).strict(),
  body: z
    .object({
      reason: z.string().trim().max(500).optional(),
    })
    .strict()
    .default({}),
};

export const listAdminOrdersSchema = {
  query: z
    .object({
      orderStatus: z.enum(ORDER_STATUSES).optional(),
      paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
      paymentMethod: z.enum(PAYMENT_METHODS).optional(),
      needsManualReview: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      q: z.string().trim().max(100).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

export const adminUpdateStatusSchema = {
  params: z.object({ orderId: objectIdSchema }).strict(),
  body: z
    .object({
      orderStatus: z.enum(['PACKING', 'READY_FOR_PICKUP']),
    })
    .strict(),
};

export const adminCollectOrderSchema = {
  params: z.object({ orderId: objectIdSchema }).strict(),
  body: z
    .object({
      collectedMethod: z.enum(STORE_TENDER_METHODS).optional(),
    })
    .strict()
    .default({}),
};

export const adminCancelOrderSchema = {
  params: z.object({ orderId: objectIdSchema }).strict(),
  body: z
    .object({
      reason: z.string().trim().min(2, 'Cancellation reason is required').max(500),
    })
    .strict(),
};
