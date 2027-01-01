import { z } from 'zod';
import mongoose from 'mongoose';

const objectIdSchema = z
  .string()
  .refine((val) => mongoose.isValidObjectId(val), 'Invalid ObjectId');

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case');

const logoRefSchema = z
  .object({
    url: z.string().trim().url('Logo URL must be valid').max(1000),
    publicId: z.string().trim().min(1).max(300),
  })
  .strict();

export const listPublicBrandsSchema = {
  query: z
    .object({
      q: z.string().trim().max(80).optional(),
    })
    .strict(),
};

export const brandSlugParamSchema = {
  params: z.object({ slug: slugSchema }).strict(),
};

export const brandIdParamSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
};

export const listAdminBrandsSchema = {
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      isActive: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      q: z.string().trim().max(80).optional(),
    })
    .strict(),
};

export const createBrandSchema = {
  body: z
    .object({
      name: z.string().trim().min(2).max(80),
      slug: slugSchema,
      description: z.string().trim().max(500).nullable().optional(),
      logo: logoRefSchema.nullable().optional(),
      isActive: z.boolean().optional(),
    })
    .strict(),
};

export const updateBrandSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      slug: slugSchema.optional(),
      description: z.string().trim().max(500).nullable().optional(),
      logo: logoRefSchema.nullable().optional(),
      isActive: z.boolean().optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided to update brand',
    }),
};
