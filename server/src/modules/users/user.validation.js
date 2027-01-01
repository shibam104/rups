import { z } from 'zod';
import mongoose from 'mongoose';

const objectIdSchema = z
  .string()
  .refine((val) => mongoose.isValidObjectId(val), 'Invalid user ID');

export const listCustomersSchema = {
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      q: z.string().trim().max(100).optional(),
      isActive: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
    })
    .strict(),
};

export const customerIdParamSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
};

export const updateCustomerStatusSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      isActive: z.boolean(),
    })
    .strict(),
};
