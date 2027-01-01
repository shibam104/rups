import mongoose from 'mongoose';
import { AppError } from '../../utils/AppError.js';
import { Product } from '../products/product.model.js';
import { assertAndLockMediaAssets } from '../media/media.service.js';
import { Brand } from './brand.model.js';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatBrand(doc) {
  return {
    id: doc._id.toString(),
    name: doc.name,
    slug: doc.slug,
    description: doc.description ?? null,
    logo: doc.logo ?? null,
    isActive: doc.isActive,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function listPublicBrands({ q } = {}) {
  const filter = { isActive: true };
  if (q) {
    const safe = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: safe }, { slug: safe }];
  }
  const docs = await Brand.find(filter).sort({ name: 1 }).lean();
  return docs.map(formatBrand);
}

export async function getPublicBrandBySlug(slug) {
  const doc = await Brand.findOne({ slug, isActive: true }).lean();
  if (!doc) {
    throw new AppError('NOT_FOUND', 'Brand not found', 404);
  }
  return formatBrand(doc);
}

export async function listAdminBrands({ page = 1, limit = 50, isActive, q } = {}) {
  const filter = {};
  if (typeof isActive === 'boolean') {
    filter.isActive = isActive;
  }
  if (q) {
    const safe = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: safe }, { slug: safe }];
  }

  const skip = (page - 1) * limit;
  const [docs, total] = await Promise.all([
    Brand.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(),
    Brand.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    items: docs.map(formatBrand),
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

export async function getAdminBrandById(id) {
  const doc = await Brand.findById(id).lean();
  if (!doc) {
    throw new AppError('NOT_FOUND', 'Brand not found', 404);
  }
  return formatBrand(doc);
}

export async function createBrand(payload) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existingSlug = await Brand.findOne({ slug: payload.slug })
        .select('_id')
        .session(dbSession)
        .lean();
      if (existingSlug) {
        throw new AppError('DUPLICATE_SLUG', 'A brand with this slug already exists', 409);
      }

      const existingName = await Brand.findOne({ name: payload.name })
        .collation({ locale: 'en', strength: 2 })
        .select('_id')
        .session(dbSession)
        .lean();
      if (existingName) {
        throw new AppError('DUPLICATE_NAME', 'A brand with this name already exists', 409);
      }

      if (payload.logo) {
        await assertAndLockMediaAssets([payload.logo], 'brands', dbSession);
      }

      const [created] = await Brand.create(
        [
          {
            name: payload.name,
            slug: payload.slug,
            description: payload.description ?? null,
            logo: payload.logo ?? null,
            isActive: payload.isActive ?? true,
          },
        ],
        { session: dbSession }
      );

      formatted = formatBrand(created);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function updateBrand(id, updates) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await Brand.findById(id).session(dbSession).lean();
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Brand not found', 404);
      }

      if (updates.slug && updates.slug !== existing.slug) {
        const slugTaken = await Brand.findOne({ slug: updates.slug, _id: { $ne: id } })
          .select('_id')
          .session(dbSession)
          .lean();
        if (slugTaken) {
          throw new AppError('DUPLICATE_SLUG', 'A brand with this slug already exists', 409);
        }
      }

      if (updates.name && updates.name.toLowerCase() !== existing.name.toLowerCase()) {
        const nameTaken = await Brand.findOne({ name: updates.name, _id: { $ne: id } })
          .collation({ locale: 'en', strength: 2 })
          .select('_id')
          .session(dbSession)
          .lean();
        if (nameTaken) {
          throw new AppError('DUPLICATE_NAME', 'A brand with this name already exists', 409);
        }
      }

      if (Object.prototype.hasOwnProperty.call(updates, 'logo') && updates.logo) {
        await assertAndLockMediaAssets([updates.logo], 'brands', dbSession);
      }

      // Write brand doc first inside the transaction to serialize against concurrent
      // product creation/activation that touches the same brand document.
      const updated = await Brand.findByIdAndUpdate(
        id,
        { $set: updates },
        { returnDocument: 'after', runValidators: true, session: dbSession }
      ).lean();

      if (updates.isActive === false && existing.isActive === true) {
        const activeProductsCount = await Product.countDocuments({
          brandId: id,
          isActive: true,
          isArchived: false,
        }).session(dbSession);
        if (activeProductsCount > 0) {
          throw new AppError(
            'BRAND_HAS_ACTIVE_PRODUCTS',
            'Cannot deactivate a brand while active products reference it',
            409
          );
        }
      }

      formatted = formatBrand(updated);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function deleteBrand(id) {
  const dbSession = await mongoose.startSession();

  try {
    await dbSession.withTransaction(async () => {
      // Acquire a write lock on the brand document BEFORE checking product references
      // so concurrent product creation/reassignment strictly serializes against delete.
      const locked = await Brand.findOneAndUpdate(
        { _id: id },
        { $set: { updatedAt: new Date() } },
        { returnDocument: 'after', session: dbSession }
      )
        .select('_id')
        .lean();

      if (!locked) {
        throw new AppError('NOT_FOUND', 'Brand not found', 404);
      }

      const referencedProducts = await Product.countDocuments({ brandId: id }).session(dbSession);
      if (referencedProducts > 0) {
        throw new AppError(
          'BRAND_HAS_PRODUCTS',
          'Cannot delete a brand that is referenced by existing products',
          409
        );
      }

      await Brand.deleteOne({ _id: id }, { session: dbSession });
    });
  } finally {
    await dbSession.endSession();
  }
}
