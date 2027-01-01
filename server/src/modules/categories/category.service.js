import mongoose from 'mongoose';
import { AppError } from '../../utils/AppError.js';
import { Product } from '../products/product.model.js';
import { assertAndLockMediaAssets } from '../media/media.service.js';
import { Category } from './category.model.js';

const MAX_HIERARCHY_DEPTH = 20;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatCategory(doc) {
  return {
    id: doc._id.toString(),
    name: doc.name,
    slug: doc.slug,
    description: doc.description ?? null,
    parentId: doc.parentId ? doc.parentId.toString() : null,
    image: doc.image ?? null,
    sortOrder: doc.sortOrder ?? 0,
    isActive: doc.isActive,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function buildCategoryTree(categories) {
  const byId = new Map();
  const roots = [];

  for (const cat of categories) {
    const formatted = formatCategory(cat);
    byId.set(formatted.id, { ...formatted, children: [] });
  }

  for (const node of byId.values()) {
    if (node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId).children.push(node);
    } else {
      roots.push(node);
    }
  }

  return roots;
}

/**
 * Ensures the candidate parent exists, does not create a self-reference or cycle,
 * and (when requireActiveAncestors is true) every ancestor in the chain is active.
 * When lockAncestors is true inside a transaction, acquires a document-level write
 * lock (`updatedAt` touch) on each ancestor along the chain so concurrent ancestor
 * deactivation or deletion strictly serializes against this operation.
 */
async function validateParentAssignment(
  categoryId,
  parentId,
  { requireActiveAncestors = false, session = null, lockAncestors = false } = {}
) {
  if (parentId === null || parentId === undefined) {
    return;
  }

  if (categoryId && categoryId.toString() === parentId.toString()) {
    throw new AppError(
      'INVALID_CATEGORY_PARENT',
      'A category cannot be its own parent',
      400
    );
  }

  const now = new Date();
  let currentId = parentId.toString();
  const visited = new Set();

  for (let depth = 0; depth < MAX_HIERARCHY_DEPTH; depth += 1) {
    if (categoryId && currentId === categoryId.toString()) {
      throw new AppError(
        'CIRCULAR_CATEGORY_HIERARCHY',
        'Assigning this parent would create a circular category hierarchy',
        400
      );
    }
    if (visited.has(currentId)) {
      throw new AppError(
        'CIRCULAR_CATEGORY_HIERARCHY',
        'Existing category hierarchy contains a cycle',
        400
      );
    }
    visited.add(currentId);

    let parent;
    if (lockAncestors && session) {
      const filter = requireActiveAncestors
        ? { _id: currentId, isActive: true }
        : { _id: currentId };
      parent = await Category.findOneAndUpdate(
        filter,
        { $set: { updatedAt: now } },
        { returnDocument: 'after', session }
      )
        .select('_id parentId isActive')
        .lean();

      if (!parent) {
        if (requireActiveAncestors) {
          const exists = await Category.findById(currentId)
            .select('_id isActive')
            .session(session)
            .lean();
          if (exists) {
            throw new AppError(
              'INACTIVE_PARENT_CATEGORY',
              'An active category must have an active parent throughout its entire ancestor chain',
              409
            );
          }
        }
        throw new AppError(
          'PARENT_CATEGORY_NOT_FOUND',
          depth === 0
            ? 'Parent category does not exist'
            : 'Category hierarchy is broken: an ancestor category does not exist',
          depth === 0 ? 400 : 409
        );
      }
    } else {
      const query = Category.findById(currentId).select('_id parentId isActive');
      if (session) query.session(session);
      parent = await query.lean();

      if (!parent) {
        throw new AppError(
          'PARENT_CATEGORY_NOT_FOUND',
          depth === 0
            ? 'Parent category does not exist'
            : 'Category hierarchy is broken: an ancestor category does not exist',
          depth === 0 ? 400 : 409
        );
      }

      if (requireActiveAncestors && !parent.isActive) {
        throw new AppError(
          'INACTIVE_PARENT_CATEGORY',
          'An active category must have an active parent throughout its entire ancestor chain',
          409
        );
      }
    }

    if (!parent.parentId) {
      return;
    }
    currentId = parent.parentId.toString();
  }

  throw new AppError(
    'CATEGORY_DEPTH_EXCEEDED',
    'Category nesting depth exceeds maximum allowed limit',
    400
  );
}

/**
 * Checks whether any descendant (direct or nested) of categoryId is currently active.
 */
async function hasActiveDescendant(rootCategoryId, session = null) {
  const visited = new Set([rootCategoryId.toString()]);
  let frontier = [rootCategoryId];

  for (let depth = 0; depth < MAX_HIERARCHY_DEPTH && frontier.length > 0; depth += 1) {
    const query = Category.find({ parentId: { $in: frontier } }).select('_id isActive');
    if (session) {
      query.session(session);
    }
    const children = await query.lean();

    const nextFrontier = [];
    for (const child of children) {
      if (child.isActive) {
        return true;
      }
      const key = child._id.toString();
      if (!visited.has(key)) {
        visited.add(key);
        nextFrontier.push(child._id);
      }
    }
    frontier = nextFrontier;
  }

  return false;
}

export async function listPublicCategories({ format = 'flat', parentId } = {}) {
  const filter = { isActive: true };
  if (parentId !== undefined) {
    filter.parentId = parentId === 'null' ? null : parentId;
  }

  const docs = await Category.find(filter).sort({ sortOrder: 1, name: 1 }).lean();
  if (format === 'tree') {
    return buildCategoryTree(docs);
  }
  return docs.map(formatCategory);
}

export async function getPublicCategoryBySlug(slug) {
  const doc = await Category.findOne({ slug, isActive: true }).lean();
  if (!doc) {
    throw new AppError('NOT_FOUND', 'Category not found', 404);
  }
  return formatCategory(doc);
}

export async function listAdminCategories({ format = 'flat', isActive, parentId, q } = {}) {
  const filter = {};
  if (typeof isActive === 'boolean') {
    filter.isActive = isActive;
  }
  if (parentId !== undefined) {
    filter.parentId = parentId === 'null' ? null : parentId;
  }
  if (q) {
    const safe = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: safe }, { slug: safe }];
  }

  const docs = await Category.find(filter).sort({ sortOrder: 1, name: 1 }).lean();
  if (format === 'tree') {
    return buildCategoryTree(docs);
  }
  return docs.map(formatCategory);
}

export async function getAdminCategoryById(id) {
  const doc = await Category.findById(id).lean();
  if (!doc) {
    throw new AppError('NOT_FOUND', 'Category not found', 404);
  }
  return formatCategory(doc);
}

export async function createCategory(payload) {
  const targetIsActive = payload.isActive ?? true;
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await Category.findOne({ slug: payload.slug })
        .select('_id')
        .session(dbSession)
        .lean();
      if (existing) {
        throw new AppError('DUPLICATE_SLUG', 'A category with this slug already exists', 409);
      }

      // Lock the complete ancestor chain inside the transaction so concurrent
      // ancestor deactivation or parent deletion serializes cleanly.
      await validateParentAssignment(null, payload.parentId ?? null, {
        requireActiveAncestors: targetIsActive,
        session: dbSession,
        lockAncestors: true,
      });

      if (payload.image) {
        await assertAndLockMediaAssets([payload.image], 'categories', dbSession);
      }

      const [created] = await Category.create(
        [
          {
            name: payload.name,
            slug: payload.slug,
            description: payload.description ?? null,
            parentId: payload.parentId ?? null,
            image: payload.image ?? null,
            sortOrder: payload.sortOrder ?? 0,
            isActive: targetIsActive,
          },
        ],
        { session: dbSession }
      );

      formatted = formatCategory(created);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function updateCategory(id, updates) {
  const dbSession = await mongoose.startSession();
  let formatted;

  try {
    await dbSession.withTransaction(async () => {
      const existing = await Category.findById(id).session(dbSession).lean();
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Category not found', 404);
      }

      if (updates.slug && updates.slug !== existing.slug) {
        const slugTaken = await Category.findOne({ slug: updates.slug, _id: { $ne: id } })
          .select('_id')
          .session(dbSession)
          .lean();
        if (slugTaken) {
          throw new AppError('DUPLICATE_SLUG', 'A category with this slug already exists', 409);
        }
      }

      const hasParentUpdate = Object.prototype.hasOwnProperty.call(updates, 'parentId');
      const nextParentId = hasParentUpdate ? updates.parentId : existing.parentId;
      const nextIsActive = updates.isActive !== undefined ? updates.isActive : existing.isActive;
      const isActivating = existing.isActive === false && nextIsActive === true;

      if (hasParentUpdate || isActivating) {
        await validateParentAssignment(id, nextParentId, {
          requireActiveAncestors: nextIsActive === true,
          session: dbSession,
          lockAncestors: true,
        });
      }

      if (Object.prototype.hasOwnProperty.call(updates, 'image') && updates.image) {
        await assertAndLockMediaAssets([updates.image], 'categories', dbSession);
      }

      // Write the category document first inside the transaction so concurrent product
      // creation/activation (which also writes this category doc) serializes against us.
      const updated = await Category.findByIdAndUpdate(
        id,
        { $set: updates },
        { returnDocument: 'after', runValidators: true, session: dbSession }
      ).lean();

      if (updates.isActive === false && existing.isActive === true) {
        const activeDescendantExists = await hasActiveDescendant(id, dbSession);
        if (activeDescendantExists) {
          throw new AppError(
            'CATEGORY_HAS_ACTIVE_CHILDREN',
            'Cannot deactivate a category while it has active descendant categories',
            409
          );
        }

        const activeProductsCount = await Product.countDocuments({
          categoryId: id,
          isActive: true,
          isArchived: false,
        }).session(dbSession);
        if (activeProductsCount > 0) {
          throw new AppError(
            'CATEGORY_HAS_ACTIVE_PRODUCTS',
            'Cannot deactivate a category while active products reference it',
            409
          );
        }
      }

      formatted = formatCategory(updated);
    });
  } finally {
    await dbSession.endSession();
  }

  return formatted;
}

export async function deleteCategory(id) {
  const dbSession = await mongoose.startSession();

  try {
    await dbSession.withTransaction(async () => {
      // Acquire a write lock on the category document BEFORE checking children/products
      // so concurrent product creation/reassignment or child creation strictly serializes.
      const locked = await Category.findOneAndUpdate(
        { _id: id },
        { $set: { updatedAt: new Date() } },
        { returnDocument: 'after', session: dbSession }
      )
        .select('_id')
        .lean();

      if (!locked) {
        throw new AppError('NOT_FOUND', 'Category not found', 404);
      }

      const childCount = await Category.countDocuments({ parentId: id }).session(dbSession);
      if (childCount > 0) {
        throw new AppError(
          'CATEGORY_HAS_CHILDREN',
          'Cannot delete a category that still has child categories',
          409
        );
      }

      const referencedProducts = await Product.countDocuments({ categoryId: id }).session(
        dbSession
      );
      if (referencedProducts > 0) {
        throw new AppError(
          'CATEGORY_HAS_PRODUCTS',
          'Cannot delete a category that is referenced by existing products',
          409
        );
      }

      await Category.deleteOne({ _id: id }, { session: dbSession });
    });
  } finally {
    await dbSession.endSession();
  }
}
