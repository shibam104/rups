import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

async function createAdminToken(email = 'admin@conc.test') {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  await User.create({ name: 'Admin', email, passwordHash, role: 'admin', isActive: true });
  const res = await request(app).post('/api/v1/auth/login').send({
    email,
    password: 'TestPassword123',
  });
  return res.body.data.accessToken;
}

async function createCat(adminToken, body) {
  const res = await request(app)
    .post('/api/v1/admin/categories')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(body);
  expect(res.status).toBe(201);
  return res.body.data;
}

async function createBrand(adminToken, body) {
  const res = await request(app)
    .post('/api/v1/admin/brands')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(body);
  expect(res.status).toBe(201);
  return res.body.data;
}

beforeAll(async () => {
  await startTestDB();
  app = createApp();
});

beforeEach(async () => {
  await clearTestDB();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await stopTestDB();
});

describe('Phase 2B.2 — Reference Integrity & Category Hierarchy Concurrency', () => {
  it('serializes concurrent active product creation against category deletion', async () => {
    const token = await createAdminToken('c1@conc.test');
    const cat = await createCat(token, { name: 'Lips', slug: 'lips' });
    const brand = await createBrand(token, { name: 'Brand A', slug: 'brand-a' });

    const [prodRes, delRes] = await Promise.all([
      request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Lipstick',
          slug: 'lipstick',
          description: 'Matte lipstick',
          categoryId: cat.id,
          brandId: brand.id,
          hasVariants: false,
          isActive: true,
          variants: [{ sku: 'LP-1', label: 'Default', pricePaise: 49900 }],
        }),
      request(app)
        .delete(`/api/v1/admin/categories/${cat.id}`)
        .set('Authorization', `Bearer ${token}`),
    ]);

    const catExists = await Category.exists({ _id: cat.id });
    const prodCount = await Product.countDocuments({ categoryId: cat.id });

    // No dangling reference allowed under any interleaving
    if (catExists) {
      expect(prodCount).toBe(1);
      expect(prodRes.status).toBe(201);
      expect(delRes.status).toBe(409);
      expect(delRes.body.error.code).toBe('CATEGORY_HAS_PRODUCTS');
    } else {
      expect(prodCount).toBe(0);
      expect(delRes.status).toBe(204);
      expect(prodRes.status).toBe(400);
      expect(prodRes.body.error.code).toBe('CATEGORY_NOT_FOUND');
    }
  });

  it('serializes concurrent active product creation against brand deletion', async () => {
    const token = await createAdminToken('c2@conc.test');
    const cat = await createCat(token, { name: 'Skin', slug: 'skin' });
    const brand = await createBrand(token, { name: 'Brand B', slug: 'brand-b' });

    const [prodRes, delRes] = await Promise.all([
      request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Serum',
          slug: 'serum',
          description: 'Vitamin C serum',
          categoryId: cat.id,
          brandId: brand.id,
          hasVariants: false,
          isActive: true,
          variants: [{ sku: 'SR-1', label: '30ml', pricePaise: 69900 }],
        }),
      request(app)
        .delete(`/api/v1/admin/brands/${brand.id}`)
        .set('Authorization', `Bearer ${token}`),
    ]);

    const brandExists = await Brand.exists({ _id: brand.id });
    const prodCount = await Product.countDocuments({ brandId: brand.id });

    if (brandExists) {
      expect(prodCount).toBe(1);
      expect(prodRes.status).toBe(201);
      expect(delRes.status).toBe(409);
      expect(delRes.body.error.code).toBe('BRAND_HAS_PRODUCTS');
    } else {
      expect(prodCount).toBe(0);
      expect(delRes.status).toBe(204);
      expect(prodRes.status).toBe(400);
      expect(prodRes.body.error.code).toBe('BRAND_NOT_FOUND');
    }
  });

  it('serializes INACTIVE product creation against category and brand deletion', async () => {
    const token = await createAdminToken('c3@conc.test');
    const cat = await createCat(token, { name: 'Hair', slug: 'hair', isActive: false });
    const brand = await createBrand(token, { name: 'Brand C', slug: 'brand-c', isActive: false });

    const [prodRes, delCatRes] = await Promise.all([
      request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Draft Shampoo',
          slug: 'draft-shampoo',
          description: 'Draft item',
          categoryId: cat.id,
          brandId: brand.id,
          hasVariants: false,
          isActive: false,
          variants: [{ sku: 'SH-1', label: '250ml', pricePaise: 39900 }],
        }),
      request(app)
        .delete(`/api/v1/admin/categories/${cat.id}`)
        .set('Authorization', `Bearer ${token}`),
    ]);

    const catExists = await Category.exists({ _id: cat.id });
    const prodCount = await Product.countDocuments({ categoryId: cat.id });

    if (catExists) {
      expect(prodCount).toBe(1);
      expect(prodRes.status).toBe(201);
      expect(delCatRes.status).toBe(409);
    } else {
      expect(prodCount).toBe(0);
      expect(delCatRes.status).toBe(204);
      expect(prodRes.status).toBe(400);
    }

    // Explicit inactive product creation vs. brand deletion
    const cat2 = await createCat(token, { name: 'Hair 2', slug: 'hair-2', isActive: false });
    const brand2 = await createBrand(token, { name: 'Brand C2', slug: 'brand-c2', isActive: false });

    const [prodBrandRes, delBrandRes] = await Promise.all([
      request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Draft Conditioner',
          slug: 'draft-conditioner',
          description: 'Draft item for brand race',
          categoryId: cat2.id,
          brandId: brand2.id,
          hasVariants: false,
          isActive: false,
          variants: [{ sku: 'CN-1', label: '250ml', pricePaise: 42900 }],
        }),
      request(app)
        .delete(`/api/v1/admin/brands/${brand2.id}`)
        .set('Authorization', `Bearer ${token}`),
    ]);

    const brand2Exists = await Brand.exists({ _id: brand2.id });
    const brand2ProdCount = await Product.countDocuments({ brandId: brand2.id });
    if (brand2Exists) {
      expect(brand2ProdCount).toBe(1);
      expect(prodBrandRes.status).toBe(201);
      expect(delBrandRes.status).toBe(409);
    } else {
      expect(brand2ProdCount).toBe(0);
      expect(delBrandRes.status).toBe(204);
      expect(prodBrandRes.status).toBe(400);
    }
  });

  it('serializes inactive product category/brand reassignment against deletion', async () => {
    const token = await createAdminToken('c4@conc.test');
    const oldCat = await createCat(token, { name: 'Old Cat', slug: 'old-cat' });
    const newCat = await createCat(token, { name: 'New Cat', slug: 'new-cat', isActive: false });
    const brand = await createBrand(token, { name: 'Brand D', slug: 'brand-d' });
    const newBrand = await createBrand(token, { name: 'Brand D2', slug: 'brand-d2', isActive: false });

    const prod = (
      await request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Draft Balm',
          slug: 'draft-balm',
          description: 'Inactive product reassignment',
          categoryId: oldCat.id,
          brandId: brand.id,
          hasVariants: false,
          isActive: false,
          variants: [{ sku: 'DB-1', label: 'Default', pricePaise: 19900 }],
        })
    ).body.data;

    const [reassignRes, delNewCatRes] = await Promise.all([
      request(app)
        .patch(`/api/v1/admin/products/${prod.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ categoryId: newCat.id }),
      request(app)
        .delete(`/api/v1/admin/categories/${newCat.id}`)
        .set('Authorization', `Bearer ${token}`),
    ]);

    const newCatExists = await Category.exists({ _id: newCat.id });
    const updatedProd = await Product.findById(prod.id).lean();

    if (newCatExists) {
      expect(updatedProd.categoryId.toString()).toBe(newCat.id);
      expect(reassignRes.status).toBe(200);
      expect(delNewCatRes.status).toBe(409);
    } else {
      expect(updatedProd.categoryId.toString()).toBe(oldCat.id);
      expect(delNewCatRes.status).toBe(204);
      expect(reassignRes.status).toBe(400);
    }

    // Explicit inactive product brand reassignment vs. brand deletion
    const [reassignBrandRes, delNewBrandRes] = await Promise.all([
      request(app)
        .patch(`/api/v1/admin/products/${prod.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ brandId: newBrand.id }),
      request(app)
        .delete(`/api/v1/admin/brands/${newBrand.id}`)
        .set('Authorization', `Bearer ${token}`),
    ]);

    const newBrandExists = await Brand.exists({ _id: newBrand.id });
    const updatedProd2 = await Product.findById(prod.id).lean();

    if (newBrandExists) {
      expect(updatedProd2.brandId.toString()).toBe(newBrand.id);
      expect(reassignBrandRes.status).toBe(200);
      expect(delNewBrandRes.status).toBe(409);
    } else {
      expect(updatedProd2.brandId.toString()).toBe(brand.id);
      expect(delNewBrandRes.status).toBe(204);
      expect(reassignBrandRes.status).toBe(400);
    }
  });

  it('serializes concurrent active child creation and parent deactivation', async () => {
    const token = await createAdminToken('c5@conc.test');
    const parent = await createCat(token, { name: 'Makeup', slug: 'makeup' });

    const [childRes, deactRes] = await Promise.all([
      request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Eyes', slug: 'eyes', parentId: parent.id, isActive: true }),
      request(app)
        .patch(`/api/v1/admin/categories/${parent.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: false }),
    ]);

    const finalParent = await Category.findById(parent.id).lean();
    const activeChildren = await Category.countDocuments({ parentId: parent.id, isActive: true });

    if (!finalParent.isActive) {
      expect(activeChildren).toBe(0);
      expect(deactRes.status).toBe(200);
      expect(childRes.status).toBe(409);
      expect(childRes.body.error.code).toBe('INACTIVE_PARENT_CATEGORY');
    } else {
      expect(activeChildren).toBe(1);
      expect(childRes.status).toBe(201);
      expect(deactRes.status).toBe(409);
      expect(deactRes.body.error.code).toBe('CATEGORY_HAS_ACTIVE_CHILDREN');
    }
  });

  it('serializes concurrent child activation and grandparent deactivation', async () => {
    const token = await createAdminToken('c6@conc.test');
    const grand = await createCat(token, { name: 'Root', slug: 'root' });
    const mid = await createCat(token, { name: 'Mid', slug: 'mid', parentId: grand.id });
    const leaf = await createCat(token, {
      name: 'Leaf',
      slug: 'leaf',
      parentId: mid.id,
      isActive: false,
    });

    const [actLeafRes, deactGrandRes] = await Promise.all([
      request(app)
        .patch(`/api/v1/admin/categories/${leaf.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: true }),
      request(app)
        .patch(`/api/v1/admin/categories/${grand.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: false }),
    ]);

    const finalGrand = await Category.findById(grand.id).lean();
    const finalLeaf = await Category.findById(leaf.id).lean();

    // Since mid is active, grand cannot deactivate either way; invariant always holds:
    // if leaf became active, grand MUST remain active.
    if (finalLeaf.isActive) {
      expect(finalGrand.isActive).toBe(true);
      expect(actLeafRes.status).toBe(200);
    } else {
      expect(finalGrand.isActive).toBe(true); // mid is still active
    }
    expect(deactGrandRes.status).toBe(409);

    // Now test with inactive leaf + inactive mid deactivated? Better: test direct active child activation race
    await request(app)
      .patch(`/api/v1/admin/categories/${leaf.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isActive: false });
    const parent2 = await createCat(token, { name: 'Parent 2', slug: 'parent-2' });
    const child2 = await createCat(token, {
      name: 'Child 2',
      slug: 'child-2',
      parentId: parent2.id,
      isActive: false,
    });

    const [actChild2, deactParent2] = await Promise.all([
      request(app)
        .patch(`/api/v1/admin/categories/${child2.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: true }),
      request(app)
        .patch(`/api/v1/admin/categories/${parent2.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: false }),
    ]);

    const fp2 = await Category.findById(parent2.id).lean();
    const fc2 = await Category.findById(child2.id).lean();
    if (!fp2.isActive) {
      expect(fc2.isActive).toBe(false);
      expect(deactParent2.status).toBe(200);
      expect(actChild2.status).toBe(409);
    } else {
      expect(fc2.isActive).toBe(true);
      expect(actChild2.status).toBe(200);
      expect(deactParent2.status).toBe(409);
    }
  });

  it('serializes concurrent active category reparenting and ancestor deactivation', async () => {
    const token = await createAdminToken('c7@conc.test');
    const targetParent = await createCat(token, { name: 'Target Parent', slug: 'target-parent' });
    const movingCat = await createCat(token, { name: 'Moving Cat', slug: 'moving-cat' });

    const [reparentRes, deactTargetRes] = await Promise.all([
      request(app)
        .patch(`/api/v1/admin/categories/${movingCat.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parentId: targetParent.id }),
      request(app)
        .patch(`/api/v1/admin/categories/${targetParent.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: false }),
    ]);

    const finalTarget = await Category.findById(targetParent.id).lean();
    const finalMoving = await Category.findById(movingCat.id).lean();

    if (!finalTarget.isActive) {
      expect(finalMoving.parentId).toBeNull();
      expect(deactTargetRes.status).toBe(200);
      expect(reparentRes.status).toBe(409);
      expect(reparentRes.body.error.code).toBe('INACTIVE_PARENT_CATEGORY');
    } else {
      expect(finalMoving.parentId.toString()).toBe(targetParent.id);
      expect(reparentRes.status).toBe(200);
      expect(deactTargetRes.status).toBe(409);
      expect(deactTargetRes.body.error.code).toBe('CATEGORY_HAS_ACTIVE_CHILDREN');
    }
  });

  it('rolls back category creation cleanly when ancestor validation/insert fails', async () => {
    const token = await createAdminToken('c8@conc.test');
    const parent = await createCat(token, { name: 'Stable Parent', slug: 'stable-parent' });

    vi.spyOn(Category, 'create').mockRejectedValueOnce(new Error('Simulated insert error'));

    const res = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Rollback Child', slug: 'rollback-child', parentId: parent.id });
    expect(res.status).toBe(500);
    expect(await Category.countDocuments({ slug: 'rollback-child' })).toBe(0);
    expect((await Category.findById(parent.id).lean()).isActive).toBe(true);
  });
});
