import { z } from 'zod';
import { MEDIA_ASSET_STATUSES } from './mediaAsset.model.js';

export const MEDIA_PURPOSES = Object.freeze(['products', 'categories', 'brands']);

function parsePositiveIntParam(val) {
  if (val === undefined) return undefined;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!/^\d+$/.test(trimmed)) return NaN;
    return Number(trimmed);
  }
  return typeof val === 'number' ? val : NaN;
}

export const listMediaSchema = {
  query: z
    .object({
      purpose: z.enum(MEDIA_PURPOSES).optional(),
      status: z.enum(MEDIA_ASSET_STATUSES).optional(),
      needsManualReview: z
        .enum(['true', 'false'])
        .transform((val) => val === 'true')
        .optional(),
      page: z.preprocess(parsePositiveIntParam, z.number().int().min(1).default(1)),
      limit: z.preprocess(parsePositiveIntParam, z.number().int().min(1).max(100).default(20)),
    })
    .strict(),
};

export const uploadMediaSchema = {
  body: z
    .object({
      purpose: z.enum(MEDIA_PURPOSES, {
        error: 'purpose must be one of: products, categories, brands',
      }),
    })
    .strict(),
};

export const deleteMediaSchema = {
  body: z
    .object({
      publicId: z
        .string()
        .trim()
        .min(1, 'publicId is required')
        .max(300)
        .refine((val) => !val.includes('..') && !val.startsWith('/'), 'Invalid publicId format'),
    })
    .strict(),
};
