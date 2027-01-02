import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { buildCanonicalOptionKey } from '../src/modules/products/product.service.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { MediaAsset } from '../src/modules/media/mediaAsset.model.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;
const CLOUDINARY_PUBLIC_ID = 'dev/products/balm';
const CLOUDINARY_IMG = `https://res.cloudinary.com/demo-cloud/image/upload/v1/${CLOUDINARY_PUBLIC_ID}.jpg`;

async function createToken(role, email) {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  await User.create({ name: `${role} user`, email, passwordHash, role, isActive: true });
  const res = await request(app).post('/api/v1/auth/login').send({
    email,
    password: 'TestPassword123',
  });
  return res.body.data.accessToken;
}

async function seedCatalog(adminToken) {
  const category = (
    await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Lips', slug: 'lips' })
  ).body.data;

  const brand = (
    await request(app)
      .post('/api/v1/admin/brands')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Velvet Beauty', slug: 'velvet-beauty' })
  ).body.data;

  return { category, brand };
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

describe('Products & Product Variants (Phase 2B)', () => {
  it('creates single-variant and multi-variant products with zero stock and enforces public/admin visibility', async () => {
    const adminToken = await createToken('admin', 'admin@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    await MediaAsset.create({
      publicId: CLOUDINARY_PUBLIC_ID,
      url: CLOUDINARY_IMG,
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 400,
      height: 400,
      bytes: 2048,
      status: 'AVAILABLE',
    });

    // Single-variant product
    const single = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Hydrating Lip Balm',
        slug: 'hydrating-lip-balm',
        description: 'Everyday moisturizing lip balm',
        categoryId: category.id,
        brandId: brand.id,
        hasVariants: false,
        images: [{ url: CLOUDINARY_IMG, publicId: 'dev/products/balm', isPrimary: true }],
        variants: [
          {
            sku: 'balm-001',
            label: 'Standard 10g',
            pricePaise: 29900,
            mrpPaise: 34900,
            lowStockThreshold: 8,
          },
        ],
      });
    expect(single.status).toBe(201);
    expect(single.body.data.variants[0].sku).toBe('BALM-001');
    expect(single.body.data.variants[0].stockQuantity).toBe(0);
    expect(single.body.data.variants[0].reservedQuantity).toBe(0);
    expect(single.body.data.defaultVariantId).toBe(single.body.data.variants[0].id);

    // Multi-variant product
    const multi = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Velvet Matte Lipstick',
        slug: 'velvet-matte-lipstick',
        description: 'Rich pigment matte finish',
        categoryId: category.id,
        brandId: brand.id,
        hasVariants: true,
        optionNames: ['Shade'],
        defaultVariantSku: 'LIP-NUDE',
        variants: [
          {
            sku: 'lip-ruby',
            label: 'Ruby Red',
            optionValues: { Shade: 'Ruby Red' },
            swatchHex: '#A81C2F',
            pricePaise: 59900,
            mrpPaise: 69900,
          },
          {
            sku: 'lip-nude',
            label: 'Soft Nude',
            optionValues: { Shade: 'Soft Nude' },
            swatchHex: '#C99684',
            pricePaise: 54900,
            mrpPaise: 69900,
          },
        ],
      });
    expect(multi.status).toBe(201);
    expect(multi.body.data.variants).toHaveLength(2);
    const nudeVariant = multi.body.data.variants.find((v) => v.sku === 'LIP-NUDE');
    expect(multi.body.data.defaultVariantId).toBe(nudeVariant.id);

    // Public list supports search, filter, sort, pagination and hides stockQuantity/reservedQuantity
    const pubList = await request(app).get('/api/v1/products?sort=price_asc&category=lips&brand=velvet-beauty');
    expect(pubList.status).toBe(200);
    expect(pubList.body.data.map((p) => p.slug)).toEqual([
      'hydrating-lip-balm',
      'velvet-matte-lipstick',
    ]);
    expect(pubList.body.data[0].variants[0].stockQuantity).toBeUndefined();
    expect(pubList.body.data[0].variants[0].reservedQuantity).toBeUndefined();
    expect(pubList.body.data[0].variants[0].availableQuantity).toBe(0);

    const search = await request(app).get('/api/v1/products?q=Velvet');
    expect(search.body.data).toHaveLength(1);
    expect(search.body.data[0].minPricePaise).toBe(54900);
    expect(search.body.data[0].maxPricePaise).toBe(59900);

    const minPrice = await request(app).get('/api/v1/products?minPrice=40000');
    expect(minPrice.body.data.map((p) => p.slug)).toEqual(['velvet-matte-lipstick']);

    // Public detail works
    const detail = await request(app).get('/api/v1/products/velvet-matte-lipstick');
    expect(detail.status).toBe(200);
    expect(detail.body.data.variants).toHaveLength(2);

    // Archive hides product publicly, still visible to admin
    const arch = await request(app)
      .post(`/api/v1/admin/products/${multi.body.data.id}/archive`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(arch.status).toBe(200);
    expect(arch.body.data.isArchived).toBe(true);
    expect(arch.body.data.isActive).toBe(false);
    expect((await request(app).get('/api/v1/products/velvet-matte-lipstick')).status).toBe(404);

    const adminList = await request(app)
      .get('/api/v1/admin/products?isArchived=true')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminList.body.data).toHaveLength(1);
    expect(adminList.body.data[0].slug).toBe('velvet-matte-lipstick');
  });

  it('rejects duplicate slug, invalid/inactive category or brand, invalid image URLs, and direct stock mutation', async () => {
    const adminToken = await createToken('admin', 'admin2@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    const inactiveCat = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Hidden', slug: 'hidden', isActive: false })
    ).body.data;

    const inactiveBrand = (
      await request(app)
        .post('/api/v1/admin/brands')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Hidden Brand', slug: 'hidden-brand', isActive: false })
    ).body.data;

    const base = {
      name: 'Glow Gloss',
      slug: 'glow-gloss',
      description: 'Glossy finish',
      categoryId: category.id,
      brandId: brand.id,
      hasVariants: false,
      variants: [{ sku: 'GLOSS-1', label: 'Clear', pricePaise: 39900 }],
    };

    expect(
      (
        await request(app)
          .post('/api/v1/admin/products')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(base)
      ).status
    ).toBe(201);

    // Duplicate slug
    const dupSlug = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ...base, variants: [{ sku: 'GLOSS-2', label: 'Clear', pricePaise: 39900 }] });
    expect(dupSlug.status).toBe(409);
    expect(dupSlug.body.error.code).toBe('DUPLICATE_SLUG');

    // Non-existent category
    expect(
      (
        await request(app)
          .post('/api/v1/admin/products')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({
            ...base,
            slug: 'missing-cat',
            categoryId: new mongoose.Types.ObjectId().toString(),
            variants: [{ sku: 'GLOSS-3', label: 'Clear', pricePaise: 39900 }],
          })
      ).status
    ).toBe(400);

    // Inactive category / brand rejected for active product
    const inactCatRes = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ...base,
        slug: 'inact-cat',
        categoryId: inactiveCat.id,
        variants: [{ sku: 'GLOSS-4', label: 'Clear', pricePaise: 39900 }],
      });
    expect(inactCatRes.status).toBe(409);
    expect(inactCatRes.body.error.code).toBe('INACTIVE_CATEGORY');

    const inactBrandRes = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ...base,
        slug: 'inact-brand',
        brandId: inactiveBrand.id,
        variants: [{ sku: 'GLOSS-5', label: 'Clear', pricePaise: 39900 }],
      });
    expect(inactBrandRes.status).toBe(409);
    expect(inactBrandRes.body.error.code).toBe('INACTIVE_BRAND');

    // Arbitrary external image URL rejected
    const badImg = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ...base,
        slug: 'bad-img',
        images: [{ url: 'https://evil.example.com/pic.jpg', publicId: 'bad' }],
        variants: [{ sku: 'GLOSS-6', label: 'Clear', pricePaise: 39900 }],
      });
    expect(badImg.status).toBe(422);

    // Direct stockQuantity / reservedQuantity rejected on create
    const badStock = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ...base,
        slug: 'bad-stock',
        variants: [
          { sku: 'GLOSS-7', label: 'Clear', pricePaise: 39900, stockQuantity: 50 },
        ],
      });
    expect(badStock.status).toBe(422);

    // Direct stockQuantity rejected on variant PATCH
    const existingVariant = await ProductVariant.findOne({ sku: 'GLOSS-1' });
    const patchStock = await request(app)
      .patch(`/api/v1/admin/variants/${existingVariant._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ stockQuantity: 100 });
    expect(patchStock.status).toBe(422);
    expect((await ProductVariant.findById(existingVariant._id)).stockQuantity).toBe(0);
  });

  it('enforces variant SKU uniqueness, option rules, MRP validation, defaultVariantId, and last-active-variant guard', async () => {
    const adminToken = await createToken('admin', 'admin3@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    const created = (
      await request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Foundation Pro',
          slug: 'foundation-pro',
          description: 'Full coverage',
          categoryId: category.id,
          brandId: brand.id,
          hasVariants: true,
          optionNames: ['Shade', 'Size'],
          variants: [
            {
              sku: 'FND-01',
              label: 'Ivory / 30ml',
              optionValues: { Shade: 'Ivory', Size: '30ml' },
              pricePaise: 89900,
              mrpPaise: 99900,
            },
          ],
        })
    ).body.data;

    // Duplicate option combo rejected
    const dupCombo = await request(app)
      .post(`/api/v1/admin/products/${created.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sku: 'FND-02',
        label: 'Ivory / 30ml Dup',
        optionValues: { Shade: 'ivory', Size: '30ML' },
        pricePaise: 89900,
      });
    expect(dupCombo.status).toBe(409);
    expect(dupCombo.body.error.code).toBe('DUPLICATE_OPTION_COMBINATION');

    // Invalid option values rejected
    const badOpt = await request(app)
      .post(`/api/v1/admin/products/${created.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sku: 'FND-03',
        label: 'Bad',
        optionValues: { Shade: 'Beige', Color: 'Wrong' },
        pricePaise: 89900,
      });
    expect(badOpt.status).toBe(400);

    // Invalid MRP (< pricePaise) rejected on create and update
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/products/${created.id}/variants`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({
            sku: 'FND-04',
            label: 'Bad MRP',
            optionValues: { Shade: 'Beige', Size: '30ml' },
            pricePaise: 89900,
            mrpPaise: 50000,
          })
      ).status
    ).toBe(422);

    const v1Id = created.variants[0].id;
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/variants/${v1Id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ pricePaise: 120000 }) // existing mrpPaise is 99900 < 120000
      ).status
    ).toBe(422);

    // Cannot deactivate last active variant while product is active
    const lastActive = await request(app)
      .patch(`/api/v1/admin/variants/${v1Id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    expect(lastActive.status).toBe(409);
    expect(lastActive.body.error.code).toBe('LAST_ACTIVE_VARIANT');

    // Concurrent SKU creation cannot create duplicates
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/admin/products/${created.id}/variants`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          sku: 'FND-RACE',
          label: 'Sand / 30ml',
          optionValues: { Shade: 'Sand', Size: '30ml' },
          pricePaise: 89900,
        }),
      request(app)
        .post(`/api/v1/admin/products/${created.id}/variants`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          sku: 'FND-RACE',
          label: 'Honey / 30ml',
          optionValues: { Shade: 'Honey', Size: '30ml' },
          pricePaise: 89900,
        }),
    ]);
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([201, 409]);
  });

  it('protects categories and brands referenced by products from deletion and deactivation', async () => {
    const adminToken = await createToken('admin', 'admin4@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    const product = (
      await request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Lip Liner',
          slug: 'lip-liner',
          description: 'Smooth liner',
          categoryId: category.id,
          brandId: brand.id,
          hasVariants: false,
          variants: [{ sku: 'LINER-1', label: 'Nude', pricePaise: 24900 }],
        })
    ).body.data;

    // Deactivation blocked while active product references category/brand
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/categories/${category.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ isActive: false })
      ).body.error.code
    ).toBe('CATEGORY_HAS_ACTIVE_PRODUCTS');

    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/brands/${brand.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ isActive: false })
      ).body.error.code
    ).toBe('BRAND_HAS_ACTIVE_PRODUCTS');

    // Deletion blocked even after product is archived
    await request(app)
      .post(`/api/v1/admin/products/${product.id}/archive`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(
      (
        await request(app)
          .delete(`/api/v1/admin/categories/${category.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
      ).body.error.code
    ).toBe('CATEGORY_HAS_PRODUCTS');

    expect(
      (
        await request(app)
          .delete(`/api/v1/admin/brands/${brand.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
      ).body.error.code
    ).toBe('BRAND_HAS_PRODUCTS');
  });

  it('rolls back product creation cleanly when initial variant creation fails', async () => {
    const adminToken = await createToken('admin', 'admin5@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    vi.spyOn(ProductVariant, 'create').mockRejectedValueOnce(new Error('Simulated variant error'));

    const res = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Rollback Product',
        slug: 'rollback-product',
        description: 'Should not persist',
        categoryId: category.id,
        brandId: brand.id,
        hasVariants: false,
        variants: [{ sku: 'ROLL-1', label: 'Default', pricePaise: 19900 }],
      });
    expect(res.status).toBe(500);

    expect(await Product.countDocuments({ slug: 'rollback-product' })).toBe(0);
    expect(await ProductVariant.countDocuments({ sku: 'ROLL-1' })).toBe(0);
  });

  it('denies customer, staff, and unauthenticated users from admin product/variant mutations', async () => {
    const customerToken = await createToken('customer', 'cust@prod.test');
    const staffToken = await createToken('staff', 'staff@prod.test');

    expect((await request(app).get('/api/v1/admin/products')).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/products')
          .set('Authorization', `Bearer ${customerToken}`)
          .send({})
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/products')
          .set('Authorization', `Bearer ${staffToken}`)
          .send({})
      ).status
    ).toBe(403);
  });
});

describe('Phase 2B.1 consistency, concurrency, option keys & DB pagination', () => {
  it('serializes concurrent product activation and last-variant deactivation so invariant always holds', async () => {
    const adminToken = await createToken('admin', 'race1@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    const product = (
      await request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Race Lipstick',
          slug: 'race-lipstick',
          description: 'Concurrency invariant test',
          categoryId: category.id,
          brandId: brand.id,
          hasVariants: false,
          isActive: false,
          variants: [{ sku: 'RACE-ACT-1', label: 'Default', pricePaise: 49900, isActive: true }],
        })
    ).body.data;

    const variantId = product.variants[0].id;

    const [actRes, deactRes] = await Promise.all([
      request(app)
        .patch(`/api/v1/admin/products/${product.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ isActive: true }),
      request(app)
        .patch(`/api/v1/admin/variants/${variantId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ isActive: false }),
    ]);

    const finalProduct = await Product.findById(product.id).lean();
    const finalVariant = await ProductVariant.findById(variantId).lean();

    // Regardless of which transaction won first, an active product MUST have an active variant
    if (finalProduct.isActive) {
      expect(finalVariant.isActive).toBe(true);
      expect(actRes.status).toBe(200);
      expect(deactRes.status).toBe(409);
    } else {
      expect(finalVariant.isActive).toBe(false);
      expect(deactRes.status).toBe(200);
      expect(actRes.status).toBe(409);
    }
  });

  it('serializes concurrent product creation and category/brand deactivation', async () => {
    const adminToken = await createToken('admin', 'race2@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    const [createRes, catDeactRes] = await Promise.all([
      request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Race Serum',
          slug: 'race-serum',
          description: 'Category lock test',
          categoryId: category.id,
          brandId: brand.id,
          hasVariants: false,
          isActive: true,
          variants: [{ sku: 'RACE-CAT-1', label: '30ml', pricePaise: 79900 }],
        }),
      request(app)
        .patch(`/api/v1/admin/categories/${category.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ isActive: false }),
    ]);

    const finalCategory = await Category.findById(category.id).lean();
    const activeProductsInCat = await Product.countDocuments({
      categoryId: category.id,
      isActive: true,
      isArchived: false,
    });

    if (!finalCategory.isActive) {
      expect(activeProductsInCat).toBe(0);
      expect(catDeactRes.status).toBe(200);
      expect(createRes.status).toBe(409);
    } else {
      expect(activeProductsInCat).toBe(1);
      expect(createRes.status).toBe(201);
      expect(catDeactRes.status).toBe(409);
    }

    // Same serialization test for brand deactivation
    const brand2 = (
      await request(app)
        .post('/api/v1/admin/brands')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Race Brand', slug: 'race-brand' })
    ).body.data;
    const cat2 = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Race Cat', slug: 'race-cat' })
    ).body.data;

    const [createRes2, brandDeactRes] = await Promise.all([
      request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Race Toner',
          slug: 'race-toner',
          description: 'Brand lock test',
          categoryId: cat2.id,
          brandId: brand2.id,
          hasVariants: false,
          isActive: true,
          variants: [{ sku: 'RACE-BRD-1', label: '100ml', pricePaise: 49900 }],
        }),
      request(app)
        .patch(`/api/v1/admin/brands/${brand2.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ isActive: false }),
    ]);

    const finalBrand = await Brand.findById(brand2.id).lean();
    const activeProductsInBrand = await Product.countDocuments({
      brandId: brand2.id,
      isActive: true,
      isArchived: false,
    });

    if (!finalBrand.isActive) {
      expect(activeProductsInBrand).toBe(0);
      expect(brandDeactRes.status).toBe(200);
      expect(createRes2.status).toBe(409);
    } else {
      expect(activeProductsInBrand).toBe(1);
      expect(createRes2.status).toBe(201);
      expect(brandDeactRes.status).toBe(409);
    }
  });

  it('prevents concurrent addVariant from exceeding 1 variant on single-variant products and rolls back on defaultVariantId failure', async () => {
    const adminToken = await createToken('admin', 'race3@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    const product = await Product.create({
      name: 'Empty Single',
      slug: 'empty-single',
      description: 'Single-variant concurrency check',
      categoryId: category.id,
      brandId: brand.id,
      hasVariants: false,
      optionNames: [],
      defaultVariantId: null,
      isActive: false,
      isArchived: false,
    });

    // Simulate failure during defaultVariantId assignment -> variant insert must roll back
    vi.spyOn(Product, 'updateOne').mockRejectedValueOnce(new Error('Simulated defaultVariant error'));
    const failRes = await request(app)
      .post(`/api/v1/admin/products/${product._id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sku: 'SINGLE-ROLL', label: 'Default', pricePaise: 29900 });
    expect(failRes.status).toBe(500);
    expect(await ProductVariant.countDocuments({ productId: product._id })).toBe(0);

    // Concurrent addVariant calls -> exactly one succeeds
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/admin/products/${product._id}/variants`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ sku: 'SINGLE-A', label: 'Default A', pricePaise: 29900 }),
      request(app)
        .post(`/api/v1/admin/products/${product._id}/variants`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ sku: 'SINGLE-B', label: 'Default B', pricePaise: 39900 }),
    ]);

    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([201, 409]);
    expect(await ProductVariant.countDocuments({ productId: product._id })).toBe(1);
    const updatedProduct = await Product.findById(product._id).lean();
    expect(updatedProduct.defaultVariantId).toBeTruthy();
  });

  it('produces collision-safe canonical option keys even with delimiter characters', () => {
    const key1 = buildCanonicalOptionKey(
      ['a', 'b'],
      new Map([
        ['a', 'x|b=y'],
        ['b', 'z'],
      ])
    );
    const key2 = buildCanonicalOptionKey(
      ['a', 'b'],
      new Map([
        ['a', 'x'],
        ['b', 'y|a=z'],
      ])
    );
    const key3 = buildCanonicalOptionKey(
      ['a', 'b'],
      new Map([
        ['a', 'x=1'],
        ['b', 'y=2'],
      ])
    );
    const key4 = buildCanonicalOptionKey(
      ['b', 'a'],
      new Map([
        ['a', 'X=1'],
        ['b', 'Y=2'],
      ])
    );

    expect(key1).toHaveLength(64);
    expect(key1).not.toBe(key2);
    expect(key3).toBe(key4); // Deterministic ordering + case-insensitive normalization
  });

  it('returns consistent full active price ranges when filtering and paginates in MongoDB', async () => {
    const adminToken = await createToken('admin', 'page@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    // Product with widely spaced variants: 20000 and 100000
    await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Alpha Palette',
        slug: 'alpha-palette',
        description: 'Multi-priced palette',
        categoryId: category.id,
        brandId: brand.id,
        hasVariants: true,
        optionNames: ['Size'],
        variants: [
          { sku: 'PAL-SM', label: 'Mini', optionValues: { Size: 'Mini' }, pricePaise: 20000 },
          { sku: 'PAL-LG', label: 'Full', optionValues: { Size: 'Full' }, pricePaise: 100000 },
        ],
      });

    await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Beta Cream',
        slug: 'beta-cream',
        description: 'Mid-priced cream',
        categoryId: category.id,
        brandId: brand.id,
        hasVariants: false,
        variants: [{ sku: 'CRM-1', label: '50ml', pricePaise: 50000 }],
      });

    await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Gamma Mist',
        slug: 'gamma-mist',
        description: 'High-priced mist',
        categoryId: category.id,
        brandId: brand.id,
        hasVariants: false,
        variants: [{ sku: 'MST-1', label: '100ml', pricePaise: 90000 }],
      });

    // Filter minPrice=45000 -> matches Alpha (100000), Beta (50000), Gamma (90000)
    // Displayed minPricePaise/maxPricePaise for Alpha MUST reflect ALL active variants (20000..100000)
    // Sorting price_asc uses matched variant min price: Beta (50000), Gamma (90000), Alpha (100000)
    const filtered = await request(app).get(
      '/api/v1/products?minPrice=45000&sort=price_asc&page=1&limit=2'
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.pagination).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNext: true,
      hasPrev: false,
    });
    expect(filtered.body.data.map((p) => p.slug)).toEqual(['beta-cream', 'gamma-mist']);

    const page2 = await request(app).get(
      '/api/v1/products?minPrice=45000&sort=price_asc&page=2&limit=2'
    );
    expect(page2.status).toBe(200);
    expect(page2.body.data.map((p) => p.slug)).toEqual(['alpha-palette']);
    expect(page2.body.data[0].minPricePaise).toBe(20000);
    expect(page2.body.data[0].maxPricePaise).toBe(100000);
    expect(page2.body.data[0].variants).toHaveLength(2);
  });

  it('hydrates active variants beyond 500 products in one read-only batch request and omits internal fields', async () => {
    const adminToken = await createToken('admin', 'admin@lookup.test');
    const { category, brand } = await seedCatalog(adminToken);

    const variantImg = {
      url: `https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/shade-505.jpg`,
      publicId: 'dev/products/shade-505',
      alt: 'Shade 505',
      isPrimary: true,
      sortOrder: 0,
    };
    const productImg = {
      url: CLOUDINARY_IMG,
      publicId: CLOUDINARY_PUBLIC_ID,
      alt: 'Product hero',
      isPrimary: true,
      sortOrder: 0,
    };

    // Seed an oldest target product (#505 when sorted newest-first) with active stock + reserved units
    const oldestDate = new Date('2024-01-01T00:00:00.000Z');
    const targetProduct = await Product.create({
      name: 'Archive-Deep Lip Oil',
      slug: 'archive-deep-lip-oil',
      description: 'Beyond first 500 products',
      categoryId: category.id,
      brandId: brand.id,
      hasVariants: true,
      optionNames: ['Shade'],
      images: [productImg],
      isActive: true,
      isArchived: false,
      createdAt: oldestDate,
      updatedAt: oldestDate,
    });
    const targetVariant = await ProductVariant.create({
      productId: targetProduct._id,
      sku: 'OIL-505',
      label: 'Rose Glaze',
      optionValues: { Shade: 'Rose Glaze' },
      optionKey: 'oil-505-key',
      pricePaise: 64900,
      mrpPaise: 74900,
      images: [variantImg],
      stockQuantity: 10,
      reservedQuantity: 3,
      lowStockThreshold: 4,
      isActive: true,
      isArchived: false,
    });

    // Seed a second active out-of-stock variant (uses product image fallback)
    const oosVariant = await ProductVariant.create({
      productId: targetProduct._id,
      sku: 'OIL-OOS',
      label: 'Clear Glaze',
      optionValues: { Shade: 'Clear Glaze' },
      optionKey: 'oil-oos-key',
      pricePaise: 59900,
      images: [],
      stockQuantity: 2,
      reservedQuantity: 2,
      lowStockThreshold: 1,
      isActive: true,
      isArchived: false,
    });

    // Seed inactive variant, archived variant, inactive product variant, and archived product variant
    const inactiveVariant = await ProductVariant.create({
      productId: targetProduct._id,
      sku: 'OIL-INACTIVE',
      label: 'Hidden Shade',
      optionValues: { Shade: 'Hidden' },
      optionKey: 'oil-inactive-key',
      pricePaise: 10000,
      stockQuantity: 5,
      reservedQuantity: 0,
      isActive: false,
      isArchived: false,
    });
    const archivedVariant = await ProductVariant.create({
      productId: targetProduct._id,
      sku: 'OIL-ARCHIVED',
      label: 'Retired Shade',
      optionValues: { Shade: 'Retired' },
      optionKey: 'oil-archived-key',
      pricePaise: 10000,
      stockQuantity: 5,
      reservedQuantity: 0,
      isActive: true,
      isArchived: true,
    });
    const inactiveProduct = await Product.create({
      name: 'Inactive Parent',
      slug: 'inactive-parent',
      description: 'Should stay hidden',
      categoryId: category.id,
      brandId: brand.id,
      hasVariants: false,
      optionNames: [],
      isActive: false,
      isArchived: false,
    });
    const variantOfInactiveProduct = await ProductVariant.create({
      productId: inactiveProduct._id,
      sku: 'INP-01',
      label: 'Default',
      optionKey: '__default__',
      pricePaise: 25000,
      stockQuantity: 8,
      reservedQuantity: 0,
      isActive: true,
      isArchived: false,
    });
    const archivedProduct = await Product.create({
      name: 'Archived Parent',
      slug: 'archived-parent',
      description: 'Should stay hidden',
      categoryId: category.id,
      brandId: brand.id,
      hasVariants: false,
      optionNames: [],
      isActive: true,
      isArchived: true,
    });
    const variantOfArchivedProduct = await ProductVariant.create({
      productId: archivedProduct._id,
      sku: 'ARP-01',
      label: 'Default',
      optionKey: '__default__',
      pricePaise: 25000,
      stockQuantity: 8,
      reservedQuantity: 0,
      isActive: true,
      isArchived: false,
    });

    // Seed 504 newer active products + variants so targetProduct falls beyond the first 500
    const bulkProducts = Array.from({ length: 504 }, (_, idx) => {
      const ts = new Date(Date.UTC(2025, 0, 1) + idx * 1000);
      return {
        _id: new mongoose.Types.ObjectId(),
        name: `Catalog Filler ${idx}`,
        slug: `catalog-filler-${idx}`,
        description: 'Filler product',
        categoryId: category.id,
        brandId: brand.id,
        hasVariants: false,
        optionNames: [],
        isActive: true,
        isArchived: false,
        createdAt: ts,
        updatedAt: ts,
      };
    });
    await Product.insertMany(bulkProducts, { ordered: false });
    await ProductVariant.insertMany(
      bulkProducts.map((p, idx) => ({
        productId: p._id,
        sku: `FILL-${idx}`,
        label: 'Default',
        optionKey: '__default__',
        pricePaise: 10000 + idx,
        stockQuantity: 5,
        reservedQuantity: 0,
        isActive: true,
        isArchived: false,
      })),
      { ordered: false }
    );

    // Confirm catalog listing page 5 (items 401-500) excludes targetProduct
    const page5 = await request(app).get('/api/v1/products?page=5&limit=100&sort=newest');
    expect(page5.status).toBe(200);
    expect(page5.body.pagination.total).toBe(505);
    expect(page5.body.data.some((p) => p.id === targetProduct._id.toString())).toBe(false);

    const nonexistentId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .post('/api/v1/products/variants/lookup')
      .send({
        variantIds: [
          targetVariant._id.toString(),
          targetVariant._id.toString().toUpperCase(), // deduplicated case-insensitively
          oosVariant._id.toString(),
          inactiveVariant._id.toString(),
          archivedVariant._id.toString(),
          variantOfInactiveProduct._id.toString(),
          variantOfArchivedProduct._id.toString(),
          nonexistentId,
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.meta?.requestId).toBeTruthy();

    const { items, unavailableVariantIds } = res.body.data;
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      productId: targetProduct._id.toString(),
      name: 'Archive-Deep Lip Oil',
      slug: 'archive-deep-lip-oil',
      variantId: targetVariant._id.toString(),
      sku: 'OIL-505',
      label: 'Rose Glaze',
      optionValues: { Shade: 'Rose Glaze' },
      images: [variantImg],
      productImages: [productImg],
      imageUrl: variantImg.url,
      unitPricePaise: 64900,
      availableQuantity: 7,
      isAvailable: true,
      inStock: true,
    });
    expect(items[1]).toEqual({
      productId: targetProduct._id.toString(),
      name: 'Archive-Deep Lip Oil',
      slug: 'archive-deep-lip-oil',
      variantId: oosVariant._id.toString(),
      sku: 'OIL-OOS',
      label: 'Clear Glaze',
      optionValues: { Shade: 'Clear Glaze' },
      images: [],
      productImages: [productImg],
      imageUrl: productImg.url,
      unitPricePaise: 59900,
      availableQuantity: 0,
      isAvailable: true,
      inStock: false,
    });

    // Strictly verify internal inventory/admin fields are NOT exposed
    for (const item of items) {
      expect(item).not.toHaveProperty('stockQuantity');
      expect(item).not.toHaveProperty('reservedQuantity');
      expect(item).not.toHaveProperty('lowStockThreshold');
      expect(item).not.toHaveProperty('optionKey');
      expect(item).not.toHaveProperty('isActive');
      expect(item).not.toHaveProperty('isArchived');
      expect(item).not.toHaveProperty('_lockVersion');
      expect(item).not.toHaveProperty('taxClass');
    }

    expect(unavailableVariantIds).toEqual([
      inactiveVariant._id.toString(),
      archivedVariant._id.toString(),
      variantOfInactiveProduct._id.toString(),
      variantOfArchivedProduct._id.toString(),
      nonexistentId,
    ]);
  });

  it('rejects invalid IDs, empty arrays, >50 IDs, and client-supplied product/price fields on variant lookup', async () => {
    const validId = new mongoose.Types.ObjectId().toString();

    // Empty array
    expect((await request(app).post('/api/v1/products/variants/lookup').send({ variantIds: [] })).status).toBe(422);

    // 51 IDs (even with duplicates)
    const tooMany = Array.from({ length: 51 }, () => validId);
    expect(
      (await request(app).post('/api/v1/products/variants/lookup').send({ variantIds: tooMany })).status
    ).toBe(422);

    // Non-hex / malformed IDs (including 12-char ASCII string that fools mongoose.isValidObjectId)
    for (const badId of ['not-an-id', 'abcdefghijkl', ` ${validId} `, '']) {
      const badRes = await request(app)
        .post('/api/v1/products/variants/lookup')
        .send({ variantIds: [badId] });
      expect(badRes.status).toBe(422);
    }

    // Extra untrusted client fields in body
    expect(
      (
        await request(app)
          .post('/api/v1/products/variants/lookup')
          .send({ variantIds: [validId], pricePaise: 1, name: 'Tampered', stockQuantity: 999 })
      ).status
    ).toBe(422);

    // Extra query params
    expect(
      (
        await request(app)
          .post('/api/v1/products/variants/lookup?pricePaise=1')
          .send({ variantIds: [validId] })
      ).status
    ).toBe(422);
  });

  it('allows updating variant mrpPaise >= pricePaise via findByIdAndUpdate and rejects mrpPaise < pricePaise', async () => {
    const adminToken = await createToken('admin', 'mrp-fix@prod.test');
    const { category, brand } = await seedCatalog(adminToken);

    const created = await request(app)
      .post('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Lakme Eyeliner',
        slug: 'lakme-eyeliner-mrp-test',
        description: 'MRP update regression check',
        categoryId: category.id,
        brandId: brand.id,
        hasVariants: false,
        variants: [{ sku: 'LAK-MRP-1', label: 'Default', pricePaise: 80020 }],
      });
    expect(created.status).toBe(201);
    const variantId = created.body.data.variants[0].id;

    // Updating both pricePaise and mrpPaise where mrpPaise >= pricePaise MUST succeed (200)
    const okBoth = await request(app)
      .patch(`/api/v1/admin/variants/${variantId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ pricePaise: 80020, mrpPaise: 100050, lowStockThreshold: 1000 });
    expect(okBoth.status).toBe(200);
    expect(okBoth.body.data.mrpPaise).toBe(100050);

    // Updating mrpPaise alone >= existing pricePaise MUST succeed (200)
    const okMrpOnly = await request(app)
      .patch(`/api/v1/admin/variants/${variantId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mrpPaise: 120000 });
    expect(okMrpOnly.status).toBe(200);
    expect(okMrpOnly.body.data.mrpPaise).toBe(120000);

    // Updating mrpPaise < existing pricePaise MUST still be rejected (422 INVALID_MRP)
    const badMrp = await request(app)
      .patch(`/api/v1/admin/variants/${variantId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mrpPaise: 50000 });
    expect(badMrp.status).toBe(422);
    expect(badMrp.body.error.code).toBe('INVALID_MRP');
  });
});
