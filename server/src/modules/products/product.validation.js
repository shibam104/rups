import { z } from 'zod';
import mongoose from 'mongoose';

const objectIdSchema = z
  .string()
  .refine((val) => mongoose.isValidObjectId(val), 'Invalid ObjectId');

const strictObjectIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, 'Invalid ObjectId');

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(180)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case');

const skuSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(2)
  .max(64)
  .regex(/^[A-Z0-9][A-Z0-9_-]*$/, 'SKU may only contain uppercase letters, numbers, hyphens, and underscores');

// Restrict image references strictly to HTTPS Cloudinary URLs (no arbitrary external URLs)
const imageSchema = z
  .object({
    url: z
      .string()
      .trim()
      .max(1000)
      .regex(
        /^https:\/\/res\.cloudinary\.com\/[a-zA-Z0-9_-]+\/image\/upload\/.+/,
        'Image URL must be a valid HTTPS Cloudinary image URL'
      ),
    publicId: z.string().trim().min(1).max(300),
    alt: z.string().trim().max(200).optional(),
    isPrimary: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
  })
  .strict();

const optionValuesSchema = z.record(
  z.string().trim().min(1).max(40),
  z.string().trim().min(1).max(80)
);

const attributesSchema = z
  .record(
    z.string().trim().min(1).max(60),
    z.union([z.string().trim().max(1000), z.array(z.string().trim().max(100)).max(50)])
  )
  .optional();

// Notice: stockQuantity and reservedQuantity are intentionally omitted (strictly forbidden here).
const initialVariantSchema = z
  .object({
    sku: skuSchema,
    label: z.string().trim().min(1).max(120),
    optionValues: optionValuesSchema.default({}),
    swatchHex: z
      .string()
      .trim()
      .regex(/^#[0-9A-Fa-f]{6}$/, 'swatchHex must be a valid 6-digit hex color')
      .nullable()
      .optional(),
    pricePaise: z.number().int().min(1, 'pricePaise must be a positive integer'),
    mrpPaise: z.number().int().min(1).nullable().optional(),
    images: z.array(imageSchema).max(10).optional(),
    lowStockThreshold: z.number().int().min(0).max(100000).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) => v.mrpPaise === undefined || v.mrpPaise === null || v.mrpPaise >= v.pricePaise,
    { message: 'mrpPaise must be greater than or equal to pricePaise', path: ['mrpPaise'] }
  );

export const listPublicProductsSchema = {
  query: z
    .object({
      q: z.string().trim().max(100).optional(),
      category: z.string().trim().max(180).optional(),
      brand: z.string().trim().max(100).optional(),
      minPrice: z.coerce.number().int().min(0).optional(),
      maxPrice: z.coerce.number().int().min(0).optional(),
      inStock: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      sort: z.enum(['newest', 'price_asc', 'price_desc', 'name_asc']).default('newest'),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

export const productSlugParamSchema = {
  params: z.object({ slug: slugSchema }).strict(),
};

export const lookupPublicVariantsSchema = {
  body: z
    .object({
      variantIds: z
        .array(strictObjectIdSchema)
        .min(1, 'At least one variantId is required')
        .max(50, 'Cannot look up more than 50 variants at once'),
    })
    .strict(),
  query: z.object({}).strict(),
};

export const productIdParamSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
};

export const productIdNestedParamSchema = {
  params: z.object({ productId: objectIdSchema }).strict(),
};

export const variantIdParamSchema = {
  params: z.object({ variantId: objectIdSchema }).strict(),
};

export const listAdminProductsSchema = {
  query: z
    .object({
      q: z.string().trim().max(100).optional(),
      categoryId: objectIdSchema.optional(),
      brandId: objectIdSchema.optional(),
      isActive: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      isArchived: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

export const createProductSchema = {
  body: z
    .object({
      name: z.string().trim().min(2).max(160),
      slug: slugSchema,
      description: z.string().trim().min(2).max(4000),
      categoryId: objectIdSchema,
      brandId: objectIdSchema,
      hasVariants: z.boolean().default(false),
      optionNames: z.array(z.string().trim().min(1).max(40)).max(5).default([]),
      defaultVariantSku: skuSchema.optional(),
      images: z.array(imageSchema).max(15).optional(),
      attributes: attributesSchema,
      taxClass: z.string().trim().toUpperCase().min(1).max(40).optional(),
      isActive: z.boolean().optional(),
      variants: z.array(initialVariantSchema).min(1, 'At least one variant is required').max(100),
    })
    .strict(),
};

export const updateProductSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      name: z.string().trim().min(2).max(160).optional(),
      slug: slugSchema.optional(),
      description: z.string().trim().min(2).max(4000).optional(),
      categoryId: objectIdSchema.optional(),
      brandId: objectIdSchema.optional(),
      defaultVariantId: objectIdSchema.optional(),
      images: z.array(imageSchema).max(15).optional(),
      attributes: attributesSchema,
      taxClass: z.string().trim().toUpperCase().min(1).max(40).optional(),
      isActive: z.boolean().optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided to update product',
    }),
};

export const createVariantSchema = {
  params: z.object({ productId: objectIdSchema }).strict(),
  body: initialVariantSchema,
};

export const updateVariantSchema = {
  params: z.object({ variantId: objectIdSchema }).strict(),
  body: z
    .object({
      sku: skuSchema.optional(),
      label: z.string().trim().min(1).max(120).optional(),
      optionValues: optionValuesSchema.optional(),
      swatchHex: z
        .string()
        .trim()
        .regex(/^#[0-9A-Fa-f]{6}$/, 'swatchHex must be a valid 6-digit hex color')
        .nullable()
        .optional(),
      pricePaise: z.number().int().min(1).optional(),
      mrpPaise: z.number().int().min(1).nullable().optional(),
      images: z.array(imageSchema).max(10).optional(),
      lowStockThreshold: z.number().int().min(0).max(100000).optional(),
      isActive: z.boolean().optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided to update variant',
    }),
};
