import { z } from 'zod';
import mongoose from 'mongoose';

const objectIdSchema = z
  .string()
  .refine((val) => mongoose.isValidObjectId(val), 'Invalid ObjectId');

export const createRazorpayOrderSchema = {
  body: z
    .object({
      orderId: objectIdSchema.optional(),
      orderNumber: z.string().trim().min(5).max(60).optional(),
      token: z.string().trim().min(16).max(200).optional(),
    })
    .strict()
    .refine((data) => Boolean(data.orderId) || Boolean(data.orderNumber), {
      message: 'Either orderId or orderNumber is required',
    }),
};

export const verifyRazorpayPaymentSchema = {
  body: z
    .object({
      orderId: objectIdSchema.optional(),
      orderNumber: z.string().trim().min(5).max(60).optional(),
      token: z.string().trim().min(16).max(200).optional(),
      razorpayOrderId: z.string().trim().min(5).max(100),
      razorpayPaymentId: z.string().trim().min(5).max(100),
      razorpaySignature: z
        .string()
        .trim()
        .regex(/^[0-9a-f]{64}$/i, 'razorpaySignature must be a valid SHA-256 hex digest'),
    })
    .strict()
    .refine((data) => Boolean(data.orderId) || Boolean(data.orderNumber), {
      message: 'Either orderId or orderNumber is required',
    }),
};

export const adminRefundOrderSchema = {
  params: z.object({
    orderId: objectIdSchema,
  }),
  body: z
    .object({
      reason: z.string().trim().min(3).max(500),
      orphanOrderId: z.string().trim().min(5).max(100).optional(),
      orphanPaymentId: z.string().trim().min(5).max(100).optional(),
      confirmRetryAfterReconciliation: z.boolean().optional(),
    })
    .strict()
    .refine(
      (data) => Boolean(data.orphanOrderId) === Boolean(data.orphanPaymentId),
      {
        message: 'orphanOrderId and orphanPaymentId must be provided together',
      }
    ),
};
