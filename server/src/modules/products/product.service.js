import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { AppError } from '../../utils/AppError.js';
import { Category } from '../categories/category.model.js';
import { Brand } from '../brands/brand.model.js';
import { assertAndLockMediaAssets } from '../media/media.service.js';
import { Product } from './product.model.js';
import { ProductVariant } from './productVariant.model.js';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mapDuplicateKeyError(err) {
  if (err?.code !== 11000) {
    return err;
  }
  const fields = Object.keys(err.keyPattern || {});
  if (fields.includes('sku')) {
    return new AppError('DUPLICATE_SKU', 'A variant with this SKU already exists', 409);
  }
  if (fields.includes('optionKey')) {
    return new AppError(
      'DUPLICATE_OPTION_COMBINATION',
      'A variant with this option combination already exists for this product',
      409
    );
  }
  if (fields.includes('slug')) {
    return new AppError('DUPLICATE_SLUG', 'A product with this slug already exists', 409);
  }
  return new AppError('DUPLICATE_RESOURCE', 'A duplicate resource conflict occurred', 409);
}

function normalizeOptionNames(hasVariants, rawOptionNames = []) {
  const seen = new Set();
  const normalized = [];

  for (const name of rawOptionNames) {
    const trimmed = name.trim();
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      throw new AppError(
        'DUPLICATE_OPTION_NAME',
        `Duplicate option name "${trimmed}" is not allowed`,
        400
      );
    }
    seen.add(key);
    normalized.push(trimmed);
  }

  if (!hasVariants && normalized.length > 0) {
    throw new AppError(
      'INVALID_OPTION_NAMES',
      'Single-variant products (hasVariants=false) cannot declare optionNames',
      400
    );
  }

  if (hasVariants && normalized.length === 0) {
    throw new AppError(
      'MISSING_OPTION_NAMES',
      'Multi-variant products (hasVariants=true) must declare at least one option name',
      400
    );
  }

  return normalized;
}

/**
 * Generates an unambiguous, collision-safe canonical optionKey.
 * Uses JSON.stringify over deterministically sorted [lowerName, lowerValue] tuples
 * hashed with SHA-256 (always 64 ASCII chars), preventing delimiter collisions from
 * special characters such as "=", "|", ",", or quotes.
 */
export function buildCanonicalOptionKey(optionNames, providedMap) {
  const canonicalEntries = [...optionNames]
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
    .map((name) => [name.toLowerCase(), providedMap.get(name).toLowerCase()]);

  return crypto.createHash('sha256').update(JSON.stringify(canonicalEntries)).digest('hex');
}

function normalizeAndValidateOptionValues(hasVariants, optionNames, rawOptionValues = {}) {
  const inputEntries = Object.entries(rawOptionValues || {});

  if (!hasVariants) {
    if (inputEntries.length > 0) {
      throw new AppError(
        'INVALID_OPTION_VALUES',
        'Single-variant products cannot specify optionValues',
        400
      );
    }
    return { optionValues: {}, optionKey: '__default__' };
  }

  const declaredLowerMap = new Map(optionNames.map((n) => [n.toLowerCase(), n]));
  const provided = new Map();

  for (const [key, value] of inputEntries) {
    const lowerKey = key.trim().toLowerCase();
    if (!declaredLowerMap.has(lowerKey)) {
      throw new AppError(
        'INVALID_OPTION_VALUES',
        `Undeclared option "${key}". Allowed options: ${optionNames.join(', ')}`,
        400
      );
    }
    const cleanVal = String(value).trim();
    if (!cleanVal) {
      throw new AppError(
        'INVALID_OPTION_VALUES',
        `Option "${declaredLowerMap.get(lowerKey)}" cannot be empty`,
        400
      );
    }
    provided.set(declaredLowerMap.get(lowerKey), cleanVal);
  }

  for (const requiredName of optionNames) {
    if (!provided.has(requiredName)) {
      throw new AppError(
        'INVALID_OPTION_VALUES',
        `Missing required option "${requiredName}"`,
        400
      );
    }
  }

  const optionValues = {};
  for (const name of [...optionNames].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))) {
    optionValues[name] = provided.get(name);
  }

  return {
    optionValues,
    optionKey: buildCanonicalOptionKey(optionNames, provided),
  };
}

function formatAdminVariant(v) {
  return {
    id: v._id.toString(),
    productId: v.productId.toString(),
    sku: v.sku,
    label: v.label,
    optionValues: v.optionValues || {},
    swatchHex: v.swatchHex ?? null,
    pricePaise: v.pricePaise,
    mrpPaise: v.mrpPaise ?? null,
    images: v.images || [],
    stockQuantity: v.stockQuantity,
    reservedQuantity: v.reservedQuantity,
    availableQuantity: v.stockQuantity - v.reservedQuantity,
    lowStockThreshold: v.lowStockThreshold,
    isActive: v.isActive,
    isArchived: v.isArchived,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}

function formatPublicVariant(v) {
  const availableQuantity = Math.max(0, v.stockQuantity - v.reservedQuantity);
  return {
    id: v._id.toString(),
    sku: v.sku,
    label: v.label,
    optionValues: v.optionValues || {},
    swatchHex: v.swatchHex ?? null,
    pricePaise: v.pricePaise,
    mrpPaise: v.mrpPaise ?? null,
    images: v.images || [],
    availableQuantity,
    inStock: availableQuantity > 0,
  };
}

function formatAdminProduct(p, variants = undefined) {
  const result = {
    id: p._id.toString(),
    name: p.name,
    slug: p.slug,
    description: p.description,
    categoryId: p.categoryId.toString(),
    brandId: p.brandId.toString(),
    hasVariants: p.hasVariants,
    optionNames: p.optionNames || [],
    defaultVariantId: p.defaultVariantId ? p.defaultVariantId.toString() : null,
    images: p.images || [],
    attributes: p.attributes || {},
    taxClass: p.taxClass || 'DEFAULT',
    isActive: p.isActive,
    isArchived: p.isArchived,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
  if (variants !== undefined) {
    result.variants = variants.map(formatAdminVariant);
  }
  return result;
}

function formatPublicProduct(p, activeVariants, categoryDoc = null, brandDoc = null) {
  const prices = activeVariants.map((v) => v.pricePaise);
  const inStock = activeVariants.some((v) => v.stockQuantity - v.reservedQuantity > 0);
  return {
    id: p._id.toString(),
    name: p.name,
    slug: p.slug,
    description: p.description,
    category: categoryDoc
      ? { id: categoryDoc._id.toString(), name: categoryDoc.name, slug: categoryDoc.slug }
      : { id: p.categoryId.toString() },
    brand: brandDoc
      ? { id: brandDoc._id.toString(), name: brandDoc.name, slug: brandDoc.slug }
      : { id: p.brandId.toString() },
    hasVariants: p.hasVariants,
    optionNames: p.optionNames || [],
    defaultVariantId: p.defaultVariantId ? p.defaultVariantId.toString() : null,
    images: p.images || [],
    attributes: p.attributes || {},
    // Always reflects ALL active, non-archived variants of the product (true catalog range)
    minPricePaise: prices.length > 0 ? Math.min(...prices) : null,
    maxPricePaise: prices.length > 0 ? Math.max(...prices) : null,
    inStock,
    variants: activeVariants.map(formatPublicVariant),
    createdAt: p.createdAt,
  };
}

/**
 * Acquires a document-level write lock on the parent Product inside a transaction
 * to eliminate write-skew races between product and variant lifecycle operations.
 */
async function lockProduct(productId, dbSession) {
  const locked = await Product.findOneAndUpdate(
    { _id: productId },
    { $inc: { _lockVersion: 1 } },
    { returnDocument: 'after', session: dbSession }
  ).lean();

  if (!locked) {
    throw new AppError('NOT_FOUND', 'Product not found', 404);
  }
  return locked;
}

/**
 * Validates and acquires a document-level write lock on BOTH the referenced Category
 * and Brand documents inside the transaction — even for inactive products — so that
 * concurrent category/brand deletion or deactivation strictly serializes against
 * product creation and reassignment (preventing dangling refs and write skew).
 */
async function assertAndLockCategoryAndBrand(
  categoryId,
  brandId,
  { requireActive = false },
  dbSession
) {
  const now = new Date();

  const categoryFilter = requireActive ? { _id: categoryId, isActive: true } : { _id: categoryId };
  const category = await Category.findOneAndUpdate(
    categoryFilter,
    { $set: { updatedAt: now } },
    { returnDocument: 'after', session: dbSession }
  ).lean();

  if (!category) {
    if (requireActive) {
      const exists = await Category.findById(categoryId)
        .select('_id isActive')
        .session(dbSession)
        .lean();
      if (exists) {
        throw new AppError(
          'INACTIVE_CATEGORY',
          'Active products must reference an active category',
          409
        );
      }
    }
    throw new AppError('CATEGORY_NOT_FOUND', 'Referenced category does not exist', 400);
  }

  const brandFilter = requireActive ? { _id: brandId, isActive: true } : { _id: brandId };
  const brand = await Brand.findOneAndUpdate(
    brandFilter,
    { $set: { updatedAt: now } },
    { returnDocument: 'after', session: dbSession }
  ).lean();

  if (!brand) {
    if (requireActive) {
      const exists = await Brand.findById(brandId)
        .select('_id isActive')
        .session(dbSession)
        .lean();
      if (exists) {
        throw new AppError(
          'INACTIVE_BRAND',
          'Active products must reference an active brand',
          409
        );
      }
    }
    throw new AppError('BRAND_NOT_FOUND', 'Referenced brand does not exist', 400);
  }
}

/**
 * Public catalog listing using database-side MongoDB aggregation ($facet) for filtering,
 * sorting, and pagination.
 *
 * Price semantics:
 * - Filters (`minPrice`, `maxPrice`, `inStock`) match products having AT LEAST ONE active,
 *   non-archived variant satisfying all requested conditions.
 * - Returned `minPricePaise`, `maxPricePaise`, and `variants[]` represent ALL active,
 *   non-archived variants of each matched product (never hiding cheaper/pricier shades).
 * - Sorting by `price_asc` / `price_desc` orders by the matched variants' minimum price
 *   when price filters are active, or the product's overall `minPricePaise` otherwise.
 */
export async function listPublicProducts({
  q,
  category,
  brand,
  minPrice,
  maxPrice,
  inStock,
  sort = 'newest',
  page = 1,
  limit = 20,
} = {}) {
  const productMatch = { isActive: true, isArchived: false };

  if (q) {
    const safe = new RegExp(escapeRegex(q), 'i');
    productMatch.$or = [{ name: safe }, { description: safe }];
  }

  if (category) {
    const catDoc = mongoose.isValidObjectId(category)
      ? await Category.findOne({ _id: category, isActive: true }).select('_id').lean()
      : await Category.findOne({ slug: category.toLowerCase(), isActive: true }).select('_id').lean();
    if (!catDoc) {
      return {
        items: [],
        pagination: { page, limit, total: 0, totalPages: 1, hasNext: false, hasPrev: page > 1 },
      };
    }
    productMatch.categoryId = catDoc._id;
  }

  if (brand) {
    const brandDoc = mongoose.isValidObjectId(brand)
      ? await Brand.findOne({ _id: brand, isActive: true }).select('_id').lean()
      : await Brand.findOne({ slug: brand.toLowerCase(), isActive: true }).select('_id').lean();
    if (!brandDoc) {
      return {
        items: [],
        pagination: { page, limit, total: 0, totalPages: 1, hasNext: false, hasPrev: page > 1 },
      };
    }
    productMatch.brandId = brandDoc._id;
  }

  const filterConds = [];
  if (minPrice !== undefined) {
    filterConds.push({ $gte: ['$$v.pricePaise', minPrice] });
  }
  if (maxPrice !== undefined) {
    filterConds.push({ $lte: ['$$v.pricePaise', maxPrice] });
  }
  if (inStock === true) {
    filterConds.push({ $gt: [{ $subtract: ['$$v.stockQuantity', '$$v.reservedQuantity'] }, 0] });
  }

  const matchedVariantsExpr =
    filterConds.length > 0
      ? {
          $filter: {
            input: '$activeVariants',
            as: 'v',
            cond: { $and: filterConds },
          },
        }
      : '$activeVariants';

  let sortStage;
  if (sort === 'price_asc') {
    sortStage = { matchedMinPricePaise: 1, _id: 1 };
  } else if (sort === 'price_desc') {
    sortStage = { matchedMinPricePaise: -1, _id: 1 };
  } else if (sort === 'name_asc') {
    sortStage = { name: 1, _id: 1 };
  } else {
    sortStage = { createdAt: -1, _id: -1 };
  }

  const skip = (page - 1) * limit;

  const [aggResult] = await Product.aggregate([
    { $match: productMatch },
    {
      $lookup: {
        from: 'product_variants',
        let: { pid: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$productId', '$$pid'] },
                  { $eq: ['$isActive', true] },
                  { $eq: ['$isArchived', false] },
                ],
              },
            },
          },
          { $sort: { pricePaise: 1, label: 1 } },
        ],
        as: 'activeVariants',
      },
    },
    {
      $addFields: {
        matchedVariants: matchedVariantsExpr,
      },
    },
    {
      $match: {
        'activeVariants.0': { $exists: true },
        'matchedVariants.0': { $exists: true },
      },
    },
    {
      $addFields: {
        matchedMinPricePaise: { $min: '$matchedVariants.pricePaise' },
      },
    },
    { $sort: sortStage },
    {
      $facet: {
        metadata: [{ $count: 'total' }],
        items: [
          { $skip: skip },
          { $limit: limit },
          {
            $lookup: {
              from: 'categories',
              localField: 'categoryId',
              foreignField: '_id',
              pipeline: [{ $project: { name: 1, slug: 1 } }],
              as: 'categoryDoc',
            },
          },
          {
            $lookup: {
              from: 'brands',
              localField: 'brandId',
              foreignField: '_id',
              pipeline: [{ $project: { name: 1, slug: 1 } }],
              as: 'brandDoc',
            },
          },
        ],
      },
    },
  ]);

  const total = aggResult?.metadata?.[0]?.total ?? 0;
  const totalPages = Math.ceil(total / limit) || 1;
  const rawItems = aggResult?.items || [];

  const items = rawItems.map((doc) =>
    formatPublicProduct(
      doc,
      doc.activeVariants || [],
      doc.categoryDoc?.[0] || null,
      doc.brandDoc?.[0] || null
    )
  );

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    },
  };
}

export async function getPublicProductBySlug(slug) {
  const product = await Product.findOne({ slug, isActive: true, isArchived: false }).lean();
  if (!product) {
    throw new AppError('NOT_FOUND', 'Product not found', 404);
  }

  const [variants, category, brand] = await Promise.all([
    ProductVariant.find({ productId: product._id, isActive: true, isArchived: false })
      .sort({ pricePaise: 1, label: 1 })
      .lean(),
    Category.findById(product.categoryId).select('name slug').lean(),
    Brand.findById(product.brandId).select('name slug').lean(),
  ]);

  if (variants.length === 0) {
    throw new AppError('NOT_FOUND', 'Product not found', 404);
  }

  return formatPublicProduct(product, variants, category, brand);
}

/**
 * Public read-only batch lookup for guest-cart hydration (up to 50 variant IDs).
 * Returns ONLY active, non-archived variants whose parent product is active and
 * non-archived, without exposing internal stock/reserved counters or admin fields.
 * Missing, inactive, and archived IDs are reported solely in `unavailableVariantIds`.
 */
export async function lookupPublicVariants(variantIds) {
  const seen = new Set();
  const uniqueIds = [];
  for (const rawId of variantIds) {
    const normalized = rawId.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      uniqueIds.push(normalized);
    }
  }

  const objectIds = uniqueIds.map((id) => new mongoose.Types.ObjectId(id));

  const variants = await ProductVariant.find({
    _id: { $in: objectIds },
    isActive: true,
    isArchived: false,
  })
    .select('_id productId sku label optionValues images pricePaise stockQuantity reservedQuantity')
    .lean();

  const productIds = [...new Set(variants.map((v) => v.productId.toString()))].map(
    (id) => new mongoose.Types.ObjectId(id)
  );

  const products =
    productIds.length > 0
      ? await Product.find({
          _id: { $in: productIds },
          isActive: true,
          isArchived: false,
        })
          .select('_id name slug images')
          .lean()
      : [];

  const variantMap = new Map(variants.map((v) => [v._id.toString(), v]));
  const productMap = new Map(products.map((p) => [p._id.toString(), p]));

  const items = [];
  const unavailableVariantIds = [];

  for (const id of uniqueIds) {
    const variant = variantMap.get(id);
    const product = variant ? productMap.get(variant.productId.toString()) : null;

    if (!variant || !product) {
      unavailableVariantIds.push(id);
      continue;
    }

    const availableQuantity = Math.max(0, variant.stockQuantity - variant.reservedQuantity);
    const variantImages = variant.images || [];
    const productImages = product.images || [];

    items.push({
      productId: product._id.toString(),
      name: product.name,
      slug: product.slug,
      variantId: variant._id.toString(),
      sku: variant.sku,
      label: variant.label,
      optionValues: variant.optionValues || {},
      images: variantImages,
      productImages,
      imageUrl: variantImages[0]?.url || productImages[0]?.url || null,
      unitPricePaise: variant.pricePaise,
      availableQuantity,
      isAvailable: true,
      inStock: availableQuantity > 0,
    });
  }

  return { items, unavailableVariantIds };
}

export async function listAdminProducts({
  q,
  categoryId,
  brandId,
  isActive,
  isArchived,
  page = 1,
  limit = 20,
} = {}) {
  const filter = {};
  if (typeof isActive === 'boolean') filter.isActive = isActive;
  if (typeof isArchived === 'boolean') filter.isArchived = isArchived;
  if (categoryId) filter.categoryId = categoryId;
  if (brandId) filter.brandId = brandId;
  if (q) {
    const safe = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: safe }, { slug: safe }, { description: safe }];
  }

  const skip = (page - 1) * limit;
  const [products, total] = await Promise.all([
    Product.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    Product.countDocuments(filter),
  ]);

  const productIds = products.map((p) => p._id);
  const variants =
    productIds.length > 0
      ? await ProductVariant.find({ productId: { $in: productIds } })
          .sort({ pricePaise: 1, label: 1 })
          .lean()
      : [];

  const variantsByProduct = new Map();
  for (const v of variants) {
    const key = v.productId.toString();
    if (!variantsByProduct.has(key)) variantsByProduct.set(key, []);
    variantsByProduct.get(key).push(v);
  }

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    items: products.map((p) =>
      formatAdminProduct(p, variantsByProduct.get(p._id.toString()) || [])
    ),
    pagination: { page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
  };
}

export async function getAdminProductById(id) {
  const product = await Product.findById(id).lean();
  if (!product) {
    throw new AppError('NOT_FOUND', 'Product not found', 404);
  }
  const variants = await ProductVariant.find({ productId: product._id })
    .sort({ pricePaise: 1, label: 1 })
    .lean();
  return formatAdminProduct(product, variants);
}

export async function createProduct(payload) {
  const targetIsActive = payload.isActive ?? true;
  const optionNames = normalizeOptionNames(payload.hasVariants, payload.optionNames);

  if (!payload.hasVariants && payload.variants.length !== 1) {
    throw new AppError(
      'INVALID_VARIANT_COUNT',
      'Single-variant products (hasVariants=false) must have exactly one variant',
      400
    );
  }

  const seenSkus = new Set();
  const seenOptionKeys = new Set();
  const preparedVariants = payload.variants.map((v) => {
    const upperSku = v.sku.toUpperCase();
    if (seenSkus.has(upperSku)) {
      throw new AppError('DUPLICATE_SKU', `Duplicate SKU "${upperSku}" in request`, 409);
    }
    seenSkus.add(upperSku);

    const { optionValues, optionKey } = normalizeAndValidateOptionValues(
      payload.hasVariants,
      optionNames,
      v.optionValues
    );
    if (seenOptionKeys.has(optionKey)) {
      throw new AppError(
        'DUPLICATE_OPTION_COMBINATION',
        'Duplicate variant option combination in request',
        409
      );
    }
    seenOptionKeys.add(optionKey);

    return {
      sku: upperSku,
      label: v.label,
      optionValues,
      optionKey,
      swatchHex: v.swatchHex ?? null,
      pricePaise: v.pricePaise,
      mrpPaise: v.mrpPaise ?? null,
      images: v.images ?? [],
      stockQuantity: 0,
      reservedQuantity: 0,
      lowStockThreshold: v.lowStockThreshold ?? 5,
      isActive: v.isActive ?? true,
      isArchived: false,
    };
  });

  const activeVariants = preparedVariants.filter((v) => v.isActive);
  if (targetIsActive && activeVariants.length === 0) {
    throw new AppError(
      'NO_ACTIVE_VARIANTS',
      'An active product must have at least one active, non-archived variant',
      409
    );
  }

  const dbSession = await mongoose.startSession();
  let createdResult;

  try {
    await dbSession.withTransaction(async () => {
      const slugExists = await Product.findOne({ slug: payload.slug })
        .select('_id')
        .session(dbSession)
        .lean();
      if (slugExists) {
        throw new AppError('DUPLICATE_SLUG', 'A product with this slug already exists', 409);
      }

      await assertAndLockCategoryAndBrand(
        payload.categoryId,
        payload.brandId,
        { requireActive: targetIsActive },
        dbSession
      );

      // Validate and lock all parent product + variant images in the same transaction
      const allImages = [
        ...(payload.images ?? []),
        ...preparedVariants.flatMap((v) => v.images ?? []),
      ];
      if (allImages.length > 0) {
        await assertAndLockMediaAssets(allImages, 'products', dbSession);
      }

      const [productDoc] = await Product.create(
        [
          {
            name: payload.name,
            slug: payload.slug,
            description: payload.description,
            categoryId: payload.categoryId,
            brandId: payload.brandId,
            hasVariants: payload.hasVariants,
            optionNames,
            defaultVariantId: null,
            images: payload.images ?? [],
            attributes: payload.attributes ?? {},
            taxClass: payload.taxClass ?? 'DEFAULT',
            isActive: targetIsActive,
            isArchived: false,
          },
        ],
        { session: dbSession }
      );

      const variantDocs = await ProductVariant.create(
        preparedVariants.map((v) => ({ ...v, productId: productDoc._id })),
        { session: dbSession, ordered: true }
      );

      let defaultVariant = null;
      if (payload.defaultVariantSku) {
        defaultVariant = variantDocs.find((v) => v.sku === payload.defaultVariantSku.toUpperCase());
        if (!defaultVariant || !defaultVariant.isActive || defaultVariant.isArchived) {
          throw new AppError(
            'INVALID_DEFAULT_VARIANT',
            'defaultVariantSku must reference an active, non-archived variant in this product',
            400
          );
        }
      } else {
        defaultVariant = variantDocs.find((v) => v.isActive && !v.isArchived) || null;
      }

      if (defaultVariant) {
        await Product.updateOne(
          { _id: productDoc._id },
          { $set: { defaultVariantId: defaultVariant._id } },
          { session: dbSession }
        );
        productDoc.defaultVariantId = defaultVariant._id;
      }

      createdResult = formatAdminProduct(
        productDoc.toObject(),
        variantDocs.map((v) => v.toObject())
      );
    });
  } catch (err) {
    throw mapDuplicateKeyError(err);
  } finally {
    await dbSession.endSession();
  }

  return createdResult;
}

export async function updateProduct(id, updates) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      // Lock parent Product doc to serialize against concurrent variant mutations
      const existing = await lockProduct(id, dbSession);

      if (updates.slug && updates.slug !== existing.slug) {
        const taken = await Product.findOne({ slug: updates.slug, _id: { $ne: id } })
          .select('_id')
          .session(dbSession)
          .lean();
        if (taken) {
          throw new AppError('DUPLICATE_SLUG', 'A product with this slug already exists', 409);
        }
      }

      const nextIsActive = updates.isActive !== undefined ? updates.isActive : existing.isActive;
      const nextCategoryId = updates.categoryId || existing.categoryId;
      const nextBrandId = updates.brandId || existing.brandId;

      if (existing.isArchived && nextIsActive === true) {
        throw new AppError('PRODUCT_ARCHIVED', 'Restore the product before activating it', 409);
      }

      if (updates.categoryId || updates.brandId || (nextIsActive && !existing.isActive)) {
        await assertAndLockCategoryAndBrand(
          nextCategoryId,
          nextBrandId,
          { requireActive: nextIsActive },
          dbSession
        );
      }

      if (nextIsActive && !existing.isActive) {
        const activeVariant = await ProductVariant.findOne({
          productId: id,
          isActive: true,
          isArchived: false,
        })
          .select('_id')
          .session(dbSession)
          .lean();
        if (!activeVariant) {
          throw new AppError(
            'NO_ACTIVE_VARIANTS',
            'Cannot activate a product without at least one active, non-archived variant',
            409
          );
        }
      }

      if (updates.defaultVariantId) {
        const candidate = await ProductVariant.findOne({
          _id: updates.defaultVariantId,
          productId: id,
        })
          .select('_id isActive isArchived')
          .session(dbSession)
          .lean();
        if (!candidate || !candidate.isActive || candidate.isArchived) {
          throw new AppError(
            'INVALID_DEFAULT_VARIANT',
            'defaultVariantId must reference an active, non-archived variant belonging to this product',
            400
          );
        }
      }

      if (Object.prototype.hasOwnProperty.call(updates, 'images') && updates.images?.length > 0) {
        await assertAndLockMediaAssets(updates.images, 'products', dbSession);
      }

      const updated = await Product.findByIdAndUpdate(
        id,
        { $set: updates },
        { returnDocument: 'after', runValidators: true, session: dbSession }
      ).lean();

      const variants = await ProductVariant.find({ productId: id })
        .sort({ pricePaise: 1, label: 1 })
        .session(dbSession)
        .lean();
      formatted = formatAdminProduct(updated, variants);
    });
  } catch (err) {
    throw mapDuplicateKeyError(err);
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function archiveProduct(id) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      await lockProduct(id, dbSession);
      const updated = await Product.findByIdAndUpdate(
        id,
        { $set: { isArchived: true, isActive: false } },
        { returnDocument: 'after', session: dbSession }
      ).lean();
      const variants = await ProductVariant.find({ productId: id }).session(dbSession).lean();
      formatted = formatAdminProduct(updated, variants);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function restoreProduct(id) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      await lockProduct(id, dbSession);
      const updated = await Product.findByIdAndUpdate(
        id,
        { $set: { isArchived: false } },
        { returnDocument: 'after', session: dbSession }
      ).lean();
      const variants = await ProductVariant.find({ productId: id }).session(dbSession).lean();
      formatted = formatAdminProduct(updated, variants);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function listProductVariants(productId) {
  const product = await Product.findById(productId).select('_id').lean();
  if (!product) {
    throw new AppError('NOT_FOUND', 'Product not found', 404);
  }
  const variants = await ProductVariant.find({ productId })
    .sort({ pricePaise: 1, label: 1 })
    .lean();
  return variants.map(formatAdminVariant);
}

export async function addVariant(productId, payload) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      // Lock parent Product so concurrent addVariant calls on single-variant products serialize
      const product = await lockProduct(productId, dbSession);

      if (!product.hasVariants) {
        const existingCount = await ProductVariant.countDocuments({ productId }).session(dbSession);
        if (existingCount >= 1) {
          throw new AppError(
            'SINGLE_VARIANT_PRODUCT',
            'Cannot add multiple variants to a product with hasVariants=false',
            409
          );
        }
      }

      const { optionValues, optionKey } = normalizeAndValidateOptionValues(
        product.hasVariants,
        product.optionNames || [],
        payload.optionValues
      );

      const upperSku = payload.sku.toUpperCase();
      const [dupSku, dupOption] = await Promise.all([
        ProductVariant.findOne({ sku: upperSku }).select('_id').session(dbSession).lean(),
        ProductVariant.findOne({ productId, optionKey }).select('_id').session(dbSession).lean(),
      ]);

      if (dupSku) {
        throw new AppError('DUPLICATE_SKU', 'A variant with this SKU already exists', 409);
      }
      if (dupOption) {
        throw new AppError(
          'DUPLICATE_OPTION_COMBINATION',
          'A variant with this option combination already exists for this product',
          409
        );
      }

      if (payload.images && payload.images.length > 0) {
        await assertAndLockMediaAssets(payload.images, 'products', dbSession);
      }

      const [created] = await ProductVariant.create(
        [
          {
            productId,
            sku: upperSku,
            label: payload.label,
            optionValues,
            optionKey,
            swatchHex: payload.swatchHex ?? null,
            pricePaise: payload.pricePaise,
            mrpPaise: payload.mrpPaise ?? null,
            images: payload.images ?? [],
            stockQuantity: 0,
            reservedQuantity: 0,
            lowStockThreshold: payload.lowStockThreshold ?? 5,
            isActive: payload.isActive ?? true,
            isArchived: false,
          },
        ],
        { session: dbSession }
      );

      // Assign defaultVariantId atomically within the same transaction
      if (!product.defaultVariantId && created.isActive && !created.isArchived) {
        await Product.updateOne(
          { _id: productId },
          { $set: { defaultVariantId: created._id } },
          { session: dbSession }
        );
      }

      formatted = formatAdminVariant(created);
    });
  } catch (err) {
    throw mapDuplicateKeyError(err);
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function updateVariant(variantId, updates) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await ProductVariant.findById(variantId).session(dbSession).lean();
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Variant not found', 404);
      }

      // Lock parent Product to serialize against product activation & sibling variant updates
      const product = await lockProduct(existing.productId, dbSession);

      const nextPricePaise = updates.pricePaise ?? existing.pricePaise;
      const nextMrpPaise =
        Object.prototype.hasOwnProperty.call(updates, 'mrpPaise')
          ? updates.mrpPaise
          : existing.mrpPaise;
      if (nextMrpPaise !== null && nextMrpPaise !== undefined && nextMrpPaise < nextPricePaise) {
        throw new AppError(
          'INVALID_MRP',
          'mrpPaise must be greater than or equal to pricePaise',
          422
        );
      }

      const patch = { ...updates };

      if (updates.sku && updates.sku.toUpperCase() !== existing.sku) {
        const skuTaken = await ProductVariant.findOne({
          sku: updates.sku.toUpperCase(),
          _id: { $ne: variantId },
        })
          .select('_id')
          .session(dbSession)
          .lean();
        if (skuTaken) {
          throw new AppError('DUPLICATE_SKU', 'A variant with this SKU already exists', 409);
        }
        patch.sku = updates.sku.toUpperCase();
      }

      if (Object.prototype.hasOwnProperty.call(updates, 'optionValues')) {
        const { optionValues, optionKey } = normalizeAndValidateOptionValues(
          product.hasVariants,
          product.optionNames || [],
          updates.optionValues
        );
        if (optionKey !== existing.optionKey) {
          const comboTaken = await ProductVariant.findOne({
            productId: product._id,
            optionKey,
            _id: { $ne: variantId },
          })
            .select('_id')
            .session(dbSession)
            .lean();
          if (comboTaken) {
            throw new AppError(
              'DUPLICATE_OPTION_COMBINATION',
              'A variant with this option combination already exists for this product',
              409
            );
          }
        }
        patch.optionValues = optionValues;
        patch.optionKey = optionKey;
      }

      const nextIsActive =
        updates.isActive !== undefined ? updates.isActive : existing.isActive;

      if (existing.isArchived && nextIsActive === true) {
        throw new AppError('VARIANT_ARCHIVED', 'Restore the variant before activating it', 409);
      }

      const deactivating = existing.isActive === true && nextIsActive === false;
      if (deactivating) {
        const replacement = await ProductVariant.findOne({
          productId: product._id,
          _id: { $ne: variantId },
          isActive: true,
          isArchived: false,
        })
          .select('_id')
          .session(dbSession)
          .lean();

        if (!replacement && product.isActive) {
          throw new AppError(
            'LAST_ACTIVE_VARIANT',
            'Cannot deactivate the last active variant while the parent product is active',
            409
          );
        }

        if (product.defaultVariantId && product.defaultVariantId.toString() === variantId) {
          await Product.updateOne(
            { _id: product._id },
            { $set: { defaultVariantId: replacement ? replacement._id : null } },
            { session: dbSession }
          );
        }
      }

      if (Object.prototype.hasOwnProperty.call(updates, 'images') && updates.images?.length > 0) {
        await assertAndLockMediaAssets(updates.images, 'products', dbSession);
      }

      const updated = await ProductVariant.findByIdAndUpdate(
        variantId,
        { $set: patch },
        { returnDocument: 'after', runValidators: true, session: dbSession }
      ).lean();

      if (!product.defaultVariantId && updated.isActive && !updated.isArchived) {
        await Product.updateOne(
          { _id: product._id },
          { $set: { defaultVariantId: updated._id } },
          { session: dbSession }
        );
      }

      formatted = formatAdminVariant(updated);
    });
  } catch (err) {
    throw mapDuplicateKeyError(err);
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function archiveVariant(variantId) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await ProductVariant.findById(variantId).session(dbSession).lean();
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Variant not found', 404);
      }

      const product = await lockProduct(existing.productId, dbSession);

      const replacement = await ProductVariant.findOne({
        productId: product._id,
        _id: { $ne: variantId },
        isActive: true,
        isArchived: false,
      })
        .select('_id')
        .session(dbSession)
        .lean();

      if (!replacement && product.isActive && existing.isActive) {
        throw new AppError(
          'LAST_ACTIVE_VARIANT',
          'Cannot archive the last active variant while the parent product is active',
          409
        );
      }

      if (product.defaultVariantId && product.defaultVariantId.toString() === variantId) {
        await Product.updateOne(
          { _id: product._id },
          { $set: { defaultVariantId: replacement ? replacement._id : null } },
          { session: dbSession }
        );
      }

      const updated = await ProductVariant.findByIdAndUpdate(
        variantId,
        { $set: { isArchived: true, isActive: false } },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      formatted = formatAdminVariant(updated);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function restoreVariant(variantId) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await ProductVariant.findById(variantId).session(dbSession).lean();
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Variant not found', 404);
      }

      await lockProduct(existing.productId, dbSession);

      const updated = await ProductVariant.findByIdAndUpdate(
        variantId,
        { $set: { isArchived: false } },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      formatted = formatAdminVariant(updated);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}
