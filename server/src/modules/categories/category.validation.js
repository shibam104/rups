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

const imageRefSchema = z
  .object({
    url: z.string().trim().url('Image URL must be valid').max(1000),
    publicId: z.string().trim().min(1).max(300),
  })
  .strict();

export const listPublicCategoriesSchema = {
  query: z
    .object({
      format: z.enum(['flat', 'tree']).default('flat'),
      parentId: z.union([objectIdSchema, z.literal('null')]).optional(),
    })
    .strict(),
};

export const categorySlugParamSchema = {
  params: z.object({ slug: slugSchema }).strict(),
};

export const categoryIdParamSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
};

export const listAdminCategoriesSchema = {
  query: z
    .object({
      format: z.enum(['flat', 'tree']).default('flat'),
      isActive: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      parentId: z.union([objectIdSchema, z.literal('null')]).optional(),
      q: z.string().trim().max(80).optional(),
    })
    .strict(),
};

export const createCategorySchema = {
  body: z
    .object({
      name: z.string().trim().min(2).max(80),
      slug: slugSchema,
      description: z.string().trim().max(500).nullable().optional(),
      parentId: objectIdSchema.nullable().optional(),
      image: imageRefSchema.nullable().optional(),
      sortOrder: z.number().int().min(-10000).max(10000).optional(),
      isActive: z.boolean().optional(),
    })
    .strict(),
};

export const updateCategorySchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      slug: slugSchema.optional(),
      description: z.string().trim().max(500).nullable().optional(),
      parentId: objectIdSchema.nullable().optional(),
      image: imageRefSchema.nullable().optional(),
      sortOrder: z.number().int().min(-10000).max(10000).optional(),
      isActive: z.boolean().optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided to update category',
    }),
};
