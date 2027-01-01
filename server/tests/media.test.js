import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import sharp from 'sharp';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { getCloudinary } from '../src/config/cloudinary.js';
import { User } from '../src/modules/users/user.model.js';
import { Category } from '../src/modules/categories/category.model.js';
import { Brand } from '../src/modules/brands/brand.model.js';
import { Product } from '../src/modules/products/product.model.js';
import { ProductVariant } from '../src/modules/products/productVariant.model.js';
import { MediaAsset } from '../src/modules/media/mediaAsset.model.js';
import {
  claimNextStuckMediaDeletion,
  flagExhaustedMediaDeletions,
  processClaimedStuckDeletion,
  recoverStuckMediaDeletions,
} from '../src/modules/media/media.service.js';
import { createReconciliationScheduler } from '../src/jobs/scheduler.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;
let VALID_JPEG;
let VALID_PNG;
let VALID_WEBP;
let OVERSIZED_DIM_PNG;
const FAKE_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

function mockUploadStream({ result, error } = {}) {
  const cloudinary = getCloudinary();
  return vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation((options, callback) => {
    const stream = new PassThrough();
    stream.on('finish', () => {
      if (error) {
        callback(error);
      } else {
        callback(null, {
          secure_url: `https://res.cloudinary.com/demo-cloud/image/upload/v1/${options.folder}/${options.public_id}.jpg`,
          public_id: `${options.folder}/${options.public_id}`,
          format: 'jpeg',
          width: 64,
          height: 64,
          bytes: 1234,
          ...result,
        });
      }
    });
    return stream;
  });
}

function mockDestroy(implOrResponse = { result: 'ok' }) {
  const cloudinary = getCloudinary();
  return vi.spyOn(cloudinary.uploader, 'destroy').mockImplementation(async (...args) => {
    if (typeof implOrResponse === 'function') {
      return implOrResponse(...args);
    }
    return implOrResponse;
  });
}

async function createToken(role, email) {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  await User.create({ name: `${role} user`, email, passwordHash, role, isActive: true });
  const res = await request(app).post('/api/v1/auth/login').send({
    email,
    password: 'TestPassword123',
  });
  return res.body.data.accessToken;
}

async function registerAsset(publicId, purpose = 'products', status = 'AVAILABLE') {
  const url = `https://res.cloudinary.com/demo-cloud/image/upload/v1/${publicId}.jpg`;
  return MediaAsset.create({
    publicId,
    url,
    purpose,
    environment: 'dev',
    format: 'jpeg',
    width: 64,
    height: 64,
    bytes: 1024,
    status,
  });
}

beforeAll(async () => {
  await startTestDB();
  app = createApp();

  // Generate complete, genuinely decodable image fixtures in memory via sharp
  const base = sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: 210, g: 80, b: 100 },
    },
  });
  VALID_JPEG = await base.clone().jpeg({ quality: 80 }).toBuffer();
  VALID_PNG = await base.clone().png().toBuffer();
  VALID_WEBP = await base.clone().webp({ quality: 80 }).toBuffer();
  OVERSIZED_DIM_PNG = await sharp({
    create: {
      width: 6001,
      height: 16,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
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

describe('Media module (Phase 2C + 2C.1)', () => {
  it('allows only admin to upload and delete media (denies unauth, customer, staff)', async () => {
    const customerToken = await createToken('customer', 'cust@media.test');
    const staffToken = await createToken('staff', 'staff@media.test');

    expect((await request(app).post('/api/v1/admin/media/upload')).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/media/upload')
          .set('Authorization', `Bearer ${customerToken}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/media/upload')
          .set('Authorization', `Bearer ${staffToken}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete('/api/v1/admin/media')
          .set('Authorization', `Bearer ${staffToken}`)
          .send({ publicId: 'dev/products/sample-id' })
      ).status
    ).toBe(403);
  });

  it('rejects missing file, SVG, spoofed MIME, truncated/malformed images, oversized bytes, and excessive dimensions', async () => {
    const adminToken = await createToken('admin', 'admin1@media.test');

    // Missing file
    expect(
      (
        await request(app)
          .post('/api/v1/admin/media/upload')
          .set('Authorization', `Bearer ${adminToken}`)
          .field('purpose', 'products')
      ).body.error.code
    ).toBe('FILE_REQUIRED');

    // SVG rejected
    expect(
      (
        await request(app)
          .post('/api/v1/admin/media/upload')
          .set('Authorization', `Bearer ${adminToken}`)
          .field('purpose', 'products')
          .attach('file', FAKE_SVG, { filename: 'bad.svg', contentType: 'image/svg+xml' })
      ).status
    ).toBe(415);

    // Invalid magic bytes spoofed as PNG
    expect(
      (
        await request(app)
          .post('/api/v1/admin/media/upload')
          .set('Authorization', `Bearer ${adminToken}`)
          .field('purpose', 'products')
          .attach('file', FAKE_SVG, { filename: 'fake.png', contentType: 'image/png' })
      ).body.error.code
    ).toBe('INVALID_IMAGE_SIGNATURE');

    // MIME/signature mismatch
    expect(
      (
        await request(app)
          .post('/api/v1/admin/media/upload')
          .set('Authorization', `Bearer ${adminToken}`)
          .field('purpose', 'products')
          .attach('file', VALID_JPEG, { filename: 'mis.png', contentType: 'image/png' })
      ).body.error.code
    ).toBe('MIME_SIGNATURE_MISMATCH');

    // Truncated JPEG (valid header, incomplete body)
    const truncatedJpeg = VALID_JPEG.subarray(0, Math.floor(VALID_JPEG.length / 2));
    const truncRes = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'products')
      .attach('file', truncatedJpeg, { filename: 'trunc.jpg', contentType: 'image/jpeg' });
    expect(truncRes.status).toBe(400);
    expect(['INVALID_IMAGE_DATA', 'INVALID_IMAGE_DIMENSIONS']).toContain(truncRes.body.error.code);

    // Truncated/corrupted PNG (cut inside pixel data)
    const truncatedPng = VALID_PNG.subarray(0, Math.floor(VALID_PNG.length / 2));
    const corruptRes = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'products')
      .attach('file', truncatedPng, { filename: 'bad.png', contentType: 'image/png' });
    expect(corruptRes.status).toBe(400);
    expect(['INVALID_IMAGE_DATA', 'INVALID_IMAGE_DIMENSIONS']).toContain(corruptRes.body.error.code);

    // Excessive decoded image dimensions (> 6000px)
    const dimRes = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'products')
      .attach('file', OVERSIZED_DIM_PNG, { filename: 'wide.png', contentType: 'image/png' });
    expect(dimRes.status).toBe(400);
    expect(dimRes.body.error.code).toBe('IMAGE_DIMENSIONS_EXCEEDED');

    // Oversized file (> 5 MB)
    const bigBuf = Buffer.concat([VALID_PNG, Buffer.alloc(5 * 1024 * 1024 + 100)]);
    const bigRes = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'products')
      .attach('file', bigBuf, { filename: 'huge.png', contentType: 'image/png' });
    expect(bigRes.status).toBe(413);
  });

  it('validates Cloudinary upload response strictly and registers media_assets on success', async () => {
    const adminToken = await createToken('admin', 'admin2@media.test');

    // Invalid upload response (wrong cloud name, matching expected publicId) -> best-effort cleanup called
    const cleanupSpy = mockDestroy({ result: 'ok' });
    mockUploadStream({
      result: {
        secure_url: 'https://res.cloudinary.com/other-cloud/image/upload/v1/dev/products/x.jpg',
      },
    });
    const badCloud = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'products')
      .attach('file', VALID_JPEG, { filename: 'ok.jpg', contentType: 'image/jpeg' });
    expect(badCloud.status).toBe(502);
    expect(badCloud.body.error.code).toBe('INVALID_PROVIDER_RESPONSE');
    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    expect(await MediaAsset.countDocuments({})).toBe(0);

    vi.restoreAllMocks();

    // Invalid upload response (format mismatch) -> cleanup failure still preserves INVALID_PROVIDER_RESPONSE
    const cleanupFailSpy = mockDestroy(async () => {
      throw new Error('cleanup network error');
    });
    mockUploadStream({ result: { format: 'png' } });
    const badFmt = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'products')
      .attach('file', VALID_JPEG, { filename: 'ok.jpg', contentType: 'image/jpeg' });
    expect(badFmt.status).toBe(502);
    expect(badFmt.body.error.code).toBe('INVALID_PROVIDER_RESPONSE');
    expect(cleanupFailSpy).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();

    // Unexpected public_id -> MUST NOT call destroy on untrusted ID
    const untrustedDestroySpy = mockDestroy({ result: 'ok' });
    mockUploadStream({ result: { public_id: 'other/untrusted/asset' } });
    const badPid = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'products')
      .attach('file', VALID_JPEG, { filename: 'ok.jpg', contentType: 'image/jpeg' });
    expect(badPid.status).toBe(502);
    expect(badPid.body.error.code).toBe('INVALID_PROVIDER_RESPONSE');
    expect(untrustedDestroySpy).not.toHaveBeenCalled();

    vi.restoreAllMocks();

    // Valid JPEG, PNG, WebP uploads create AVAILABLE registry records
    mockUploadStream();
    const okJpeg = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'products')
      .attach('file', VALID_JPEG, { filename: 'ok.jpg', contentType: 'image/jpeg' });
    expect(okJpeg.status).toBe(201);
    const dbAsset = await MediaAsset.findOne({ publicId: okJpeg.body.data.publicId }).lean();
    expect(dbAsset).toBeTruthy();
    expect(dbAsset.status).toBe('AVAILABLE');
    expect(dbAsset.width).toBe(64);
    expect(dbAsset.height).toBe(64);

    vi.restoreAllMocks();
    mockUploadStream({ result: { format: 'png' } });
    const okPng = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'categories')
      .attach('file', VALID_PNG, { filename: 'ok.png', contentType: 'image/png' });
    expect(okPng.status).toBe(201);

    vi.restoreAllMocks();
    mockUploadStream({ result: { format: 'webp' } });
    const okWebp = await request(app)
      .post('/api/v1/admin/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'brands')
      .attach('file', VALID_WEBP, { filename: 'ok.webp', contentType: 'image/webp' });
    expect(okWebp.status).toBe(201);
  });

  it('validates cloud name, URL/publicId match, environment, purpose folder, and registry status on entity attachment', async () => {
    const adminToken = await createToken('admin', 'admin3@media.test');

    // Wrong cloud name
    const wrongCloud = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bad Cloud',
        slug: 'bad-cloud',
        image: {
          url: 'https://res.cloudinary.com/wrong-cloud/image/upload/v1/dev/categories/c1.jpg',
          publicId: 'dev/categories/c1',
        },
      });
    expect(wrongCloud.status).toBe(400);
    expect(wrongCloud.body.error.code).toBe('INVALID_MEDIA_REFERENCE');

    // Mismatched URL and publicId
    const mismatch = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Mismatch',
        slug: 'mismatch',
        image: {
          url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/categories/other.jpg',
          publicId: 'dev/categories/c1',
        },
      });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe('INVALID_MEDIA_REFERENCE');

    // Wrong environment folder
    const wrongEnv = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Wrong Env',
        slug: 'wrong-env',
        image: {
          url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/prod/categories/c1.jpg',
          publicId: 'prod/categories/c1',
        },
      });
    expect(wrongEnv.status).toBe(400);

    // Wrong purpose folder (product image used on brand)
    const prodAsset = await registerAsset('dev/products/for-prod', 'products');
    const wrongPurpose = await request(app)
      .post('/api/v1/admin/brands')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Wrong Purpose',
        slug: 'wrong-purpose',
        logo: { url: prodAsset.url, publicId: prodAsset.publicId },
      });
    expect(wrongPurpose.status).toBe(400);
    expect(wrongPurpose.body.error.code).toBe('INVALID_MEDIA_REFERENCE');

    // Unregistered fabricated asset rejected
    const fabricated = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Fabricated',
        slug: 'fabricated',
        image: {
          url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/categories/ghost.jpg',
          publicId: 'dev/categories/ghost',
        },
      });
    expect(fabricated.status).toBe(400);
    expect(fabricated.body.error.code).toBe('MEDIA_ASSET_NOT_FOUND');

    // Asset in DELETING state rejected
    const deletingAsset = await registerAsset('dev/categories/being-deleted', 'categories', 'DELETING');
    const whileDeleting = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Blocked Cat',
        slug: 'blocked-cat',
        image: { url: deletingAsset.url, publicId: deletingAsset.publicId },
      });
    expect(whileDeleting.status).toBe(409);
    expect(whileDeleting.body.error.code).toBe('MEDIA_ASSET_DELETING');
  });

  it('prevents concurrent delete and attachment races, handles concurrent deletes, and restores state on Cloudinary failure', async () => {
    const adminToken = await createToken('admin', 'admin4@media.test');

    // 1. Concurrent delete vs. attach on category
    const raceAsset = await registerAsset('dev/categories/race-cat', 'categories');
    const destroySpy = mockDestroy({ result: 'ok' });

    const [attachRes, deleteRes] = await Promise.all([
      request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Race Cat',
          slug: 'race-cat',
          image: { url: raceAsset.url, publicId: raceAsset.publicId },
        }),
      request(app)
        .delete('/api/v1/admin/media')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ publicId: raceAsset.publicId }),
    ]);

    const catExists = await Category.exists({ 'image.publicId': raceAsset.publicId });
    const assetExists = await MediaAsset.exists({ publicId: raceAsset.publicId });

    // Strict invariant: NEVER both attached and deleted!
    if (catExists) {
      expect(attachRes.status).toBe(201);
      expect(deleteRes.status).toBe(409);
      expect(assetExists).toBeTruthy();
      expect(destroySpy).not.toHaveBeenCalled();
    } else {
      expect(deleteRes.status).toBe(200);
      expect([400, 409]).toContain(attachRes.status);
      expect(assetExists).toBeNull();
      expect(destroySpy).toHaveBeenCalledTimes(1);
    }

    vi.restoreAllMocks();

    // 2. Concurrent delete requests: exactly one claims & destroys, other gets 409
    const dupAsset = await registerAsset('dev/products/dup-del', 'products');
    const destroyDup = mockDestroy(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return { result: 'ok' };
    });

    const [d1, d2] = await Promise.all([
      request(app)
        .delete('/api/v1/admin/media')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ publicId: dupAsset.publicId }),
      request(app)
        .delete('/api/v1/admin/media')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ publicId: dupAsset.publicId }),
    ]);
    expect([d1.status, d2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    expect(destroyDup).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();

    // 3. Ambiguous Cloudinary failure keeps asset in DELETING (never silently restores AVAILABLE)
    const failAsset = await registerAsset('dev/products/fail-del', 'products');
    mockDestroy(async () => {
      throw Object.assign(new Error('Cloudinary 500'), { http_code: 500 });
    });

    const failDel = await request(app)
      .delete('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicId: failAsset.publicId });
    expect(failDel.status).toBe(503);
    expect(failDel.body.error.code).toBe('MEDIA_DELETE_AMBIGUOUS');

    const heldForRecovery = await MediaAsset.findOne({ publicId: failAsset.publicId }).lean();
    expect(heldForRecovery.status).toBe('DELETING');
    expect(heldForRecovery.deleteToken).toBeNull();
    expect(heldForRecovery.deleteLeaseExpiresAt).toBeNull();
    expect(heldForRecovery.deleteAttemptCount).toBe(1);
    expect(heldForRecovery.deleteLastOutcomeAmbiguous).toBe(true);
    expect(heldForRecovery.deleteLastErrorCode).toBe('CLOUDINARY_HTTP_500');
    expect(heldForRecovery.deleteNextRetryAt).toBeInstanceOf(Date);
  });

  it('prevents concurrent deletion and attachment on products, product variants, and brands', async () => {
    const adminToken = await createToken('admin', 'admin6@media.test');

    // 1. Brand logo attachment vs. concurrent delete
    const brandAsset = await registerAsset('dev/brands/race-brand-logo', 'brands');
    const brandDestroy = mockDestroy({ result: 'ok' });

    const [brandAttach, brandDelete] = await Promise.all([
      request(app)
        .post('/api/v1/admin/brands')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Race Brand',
          slug: 'race-brand',
          logo: { url: brandAsset.url, publicId: brandAsset.publicId },
        }),
      request(app)
        .delete('/api/v1/admin/media')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ publicId: brandAsset.publicId }),
    ]);

    const brandExists = await Brand.exists({ 'logo.publicId': brandAsset.publicId });
    const brandAssetExists = await MediaAsset.exists({ publicId: brandAsset.publicId });
    if (brandExists) {
      expect(brandAttach.status).toBe(201);
      expect(brandDelete.status).toBe(409);
      expect(brandAssetExists).toBeTruthy();
      expect(brandDestroy).not.toHaveBeenCalled();
    } else {
      expect(brandDelete.status).toBe(200);
      expect([400, 409]).toContain(brandAttach.status);
      expect(brandAssetExists).toBeNull();
      expect(brandDestroy).toHaveBeenCalledTimes(1);
    }

    vi.restoreAllMocks();

    // Seed active category & brand for product/variant race tests
    const cat = await Category.create({ name: 'Race Cat', slug: 'race-cat', isActive: true });
    const brd = await Brand.create({ name: 'Seed Brand', slug: 'seed-brand', isActive: true });

    // 2. Product image attachment vs. concurrent delete
    const prodAsset = await registerAsset('dev/products/race-prod-img', 'products');
    const prodDestroy = mockDestroy({ result: 'ok' });

    const [prodAttach, prodDelete] = await Promise.all([
      request(app)
        .post('/api/v1/admin/products')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Race Product',
          slug: 'race-product',
          description: 'Image race test',
          categoryId: cat._id.toString(),
          brandId: brd._id.toString(),
          hasVariants: true,
          optionNames: ['Shade'],
          images: [{ url: prodAsset.url, publicId: prodAsset.publicId }],
          variants: [
            { sku: 'RPROD-1', label: 'Red', optionValues: { Shade: 'Red' }, pricePaise: 49900 },
          ],
        }),
      request(app)
        .delete('/api/v1/admin/media')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ publicId: prodAsset.publicId }),
    ]);

    const prodWithImg = await Product.exists({ 'images.publicId': prodAsset.publicId });
    const prodAssetExists = await MediaAsset.exists({ publicId: prodAsset.publicId });
    if (prodWithImg) {
      expect(prodAttach.status).toBe(201);
      expect(prodDelete.status).toBe(409);
      expect(prodAssetExists).toBeTruthy();
      expect(prodDestroy).not.toHaveBeenCalled();
    } else {
      expect(prodDelete.status).toBe(200);
      expect([400, 409]).toContain(prodAttach.status);
      expect(prodAssetExists).toBeNull();
      expect(prodDestroy).toHaveBeenCalledTimes(1);
    }

    vi.restoreAllMocks();

    // 3. Variant image attachment vs. concurrent delete
    const baseProd = await Product.create({
      name: 'Variant Host',
      slug: 'variant-host',
      description: 'Host product for variant image race',
      categoryId: cat._id,
      brandId: brd._id,
      hasVariants: true,
      optionNames: ['Shade'],
      isActive: false,
      isArchived: false,
    });
    const varAsset = await registerAsset('dev/products/race-var-img', 'products');
    const varDestroy = mockDestroy({ result: 'ok' });

    const [varAttach, varDelete] = await Promise.all([
      request(app)
        .post(`/api/v1/admin/products/${baseProd._id}/variants`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          sku: 'RVAR-1',
          label: 'Plum',
          optionValues: { Shade: 'Plum' },
          pricePaise: 59900,
          images: [{ url: varAsset.url, publicId: varAsset.publicId }],
        }),
      request(app)
        .delete('/api/v1/admin/media')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ publicId: varAsset.publicId }),
    ]);

    const varWithImg = await ProductVariant.exists({ 'images.publicId': varAsset.publicId });
    const varAssetExists = await MediaAsset.exists({ publicId: varAsset.publicId });
    if (varWithImg) {
      expect(varAttach.status).toBe(201);
      expect(varDelete.status).toBe(409);
      expect(varAssetExists).toBeTruthy();
      expect(varDestroy).not.toHaveBeenCalled();
    } else {
      expect(varDelete.status).toBe(200);
      expect([400, 409]).toContain(varAttach.status);
      expect(varAssetExists).toBeNull();
      expect(varDestroy).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses deletion for assets referenced by products, variants, categories, or brands (incl. inactive/archived)', async () => {
    const adminToken = await createToken('admin', 'admin5@media.test');
    const destroySpy = mockDestroy({ result: 'ok' });

    const catAsset = await registerAsset('dev/categories/cat-img-1', 'categories');
    const brandAsset = await registerAsset('dev/brands/brand-logo-1', 'brands');
    const prodAsset = await registerAsset('dev/products/prod-img-1', 'products');
    const varAsset = await registerAsset('dev/products/var-img-1', 'products');

    const cat = await Category.create({
      name: 'Inactive Cat',
      slug: 'inactive-cat',
      isActive: false,
      image: { url: catAsset.url, publicId: catAsset.publicId },
    });

    const brand = await Brand.create({
      name: 'Inactive Brand',
      slug: 'inactive-brand',
      isActive: false,
      logo: { url: brandAsset.url, publicId: brandAsset.publicId },
    });

    const prod = await Product.create({
      name: 'Archived Product',
      slug: 'archived-product',
      description: 'Historical product',
      categoryId: cat._id,
      brandId: brand._id,
      hasVariants: false,
      isActive: false,
      isArchived: true,
      images: [{ url: prodAsset.url, publicId: prodAsset.publicId }],
    });

    await ProductVariant.create({
      productId: prod._id,
      sku: 'ARCH-V1',
      label: 'Archived Variant',
      optionKey: '__default__',
      pricePaise: 29900,
      stockQuantity: 0,
      reservedQuantity: 0,
      isActive: false,
      isArchived: true,
      images: [{ url: varAsset.url, publicId: varAsset.publicId }],
    });

    for (const [asset, expectedRef] of [
      [catAsset, 'category'],
      [brandAsset, 'brand'],
      [prodAsset, 'product'],
      [varAsset, 'product_variant'],
    ]) {
      const res = await request(app)
        .delete('/api/v1/admin/media')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ publicId: asset.publicId });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('MEDIA_ASSET_IN_USE');
      expect(res.body.error.details[0].referencedBy).toBe(expectedRef);
    }

    expect(destroySpy).not.toHaveBeenCalled();
  });
});

describe('MEDIA-001 — Recovery of stuck DELETING media assets', () => {
  it('recovers stale leased and legacy unleased DELETING claims while leaving non-stale claims untouched', async () => {
    const now = new Date('2027-01-01T12:00:00.000Z');
    const staleAfterMs = 60_000;

    // 1. Stale leased claim
    const staleLeased = await MediaAsset.create({
      publicId: 'dev/products/stale-leased',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/stale-leased.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'old-token-1',
      deleteClaimedAt: new Date(now.getTime() - 120_000),
      deleteLeaseExpiresAt: new Date(now.getTime() - 5_000),
    });

    // 2. Legacy unleased DELETING doc with old updatedAt
    const staleLegacy = await MediaAsset.create({
      publicId: 'dev/products/stale-legacy',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/stale-legacy.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'legacy-token',
      deleteLeaseExpiresAt: null,
    });
    await MediaAsset.collection.updateOne(
      { _id: staleLegacy._id },
      { $set: { updatedAt: new Date(now.getTime() - 120_000) } }
    );

    // 3. Active non-stale claim — must NOT be touched
    const activeClaim = await MediaAsset.create({
      publicId: 'dev/products/active-claim',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/active-claim.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'active-token',
      deleteClaimedAt: new Date(now.getTime() - 10_000),
      deleteLeaseExpiresAt: new Date(now.getTime() + 50_000),
    });

    const destroySpy = mockDestroy({ result: 'ok' });
    const summary = await recoverStuckMediaDeletions({
      batchSize: 10,
      now,
      staleAfterMs,
      maxAttempts: 5,
    });

    expect(summary.scanned).toBe(2);
    expect(summary.deletedCount).toBe(2);
    expect(destroySpy).toHaveBeenCalledTimes(2);
    expect(await MediaAsset.exists({ _id: staleLeased._id })).toBeNull();
    expect(await MediaAsset.exists({ _id: staleLegacy._id })).toBeNull();

    const stillActive = await MediaAsset.findById(activeClaim._id).lean();
    expect(stillActive.status).toBe('DELETING');
    expect(stillActive.deleteToken).toBe('active-token');
    expect(stillActive.deleteAttemptCount).toBe(0);
  });

  it('prevents concurrent recovery workers from claiming or deleting the same stale record twice', async () => {
    const now = new Date('2027-01-01T12:00:00.000Z');
    const asset = await MediaAsset.create({
      publicId: 'dev/products/conc-recover',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/conc-recover.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'expired-tok',
      deleteLeaseExpiresAt: new Date(now.getTime() - 1_000),
    });

    const destroySpy = mockDestroy(async () => {
      await new Promise((r) => setTimeout(r, 40));
      return { result: 'ok' };
    });

    const [w1, w2] = await Promise.all([
      recoverStuckMediaDeletions({ batchSize: 5, now, staleAfterMs: 60_000, maxAttempts: 5 }),
      recoverStuckMediaDeletions({ batchSize: 5, now, staleAfterMs: 60_000, maxAttempts: 5 }),
    ]);

    expect(w1.scanned + w2.scanned).toBe(1);
    expect(w1.deletedCount + w2.deletedCount).toBe(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(await MediaAsset.exists({ _id: asset._id })).toBeNull();
  });

  it('rechecks references before deleting: restores clean non-ambiguous refs, flags manual review for ambiguous refs', async () => {
    const now = new Date('2027-01-01T12:00:00.000Z');
    const cleanRef = await MediaAsset.create({
      publicId: 'dev/categories/ref-clean',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/categories/ref-clean.jpg',
      purpose: 'categories',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'tok-clean',
      deleteLeaseExpiresAt: new Date(now.getTime() - 1_000),
      deleteLastOutcomeAmbiguous: false,
    });
    const ambigRef = await MediaAsset.create({
      publicId: 'dev/brands/ref-ambig',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/brands/ref-ambig.jpg',
      purpose: 'brands',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'tok-ambig',
      deleteLeaseExpiresAt: new Date(now.getTime() - 1_000),
      deleteLastOutcomeAmbiguous: true,
    });

    await Category.create({
      name: 'Ref Cat',
      slug: 'ref-cat',
      isActive: true,
      image: { url: cleanRef.url, publicId: cleanRef.publicId },
    });
    await Brand.create({
      name: 'Ref Brand',
      slug: 'ref-brand',
      isActive: true,
      logo: { url: ambigRef.url, publicId: ambigRef.publicId },
    });

    const destroySpy = mockDestroy({ result: 'ok' });
    const summary = await recoverStuckMediaDeletions({
      batchSize: 10,
      now,
      staleAfterMs: 60_000,
      maxAttempts: 5,
    });

    expect(destroySpy).not.toHaveBeenCalled();
    expect(summary.restoredInUseCount).toBe(1);
    expect(summary.manualReviewCount).toBe(1);

    const dbClean = await MediaAsset.findById(cleanRef._id).lean();
    expect(dbClean.status).toBe('AVAILABLE');
    expect(dbClean.deleteToken).toBeNull();
    expect(dbClean.deleteAttemptCount).toBe(0);

    const dbAmbig = await MediaAsset.findById(ambigRef._id).lean();
    expect(dbAmbig.status).toBe('DELETING');
    expect(dbAmbig.deleteNeedsManualReview).toBe(true);
    expect(dbAmbig.deleteLastOutcomeAmbiguous).toBe(true);
    expect(dbAmbig.deleteLastErrorCode).toBe('REFERENCED_WITH_AMBIGUOUS_DELETE');
  });

  it('recovers cleanly when Cloudinary delete succeeded earlier but DB finalization failed (idempotent not found)', async () => {
    const t0 = new Date('2027-01-01T12:00:00.000Z');
    const asset = await MediaAsset.create({
      publicId: 'dev/products/db-finalize-fail',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/db-finalize-fail.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'tok-init',
      deleteLeaseExpiresAt: new Date(t0.getTime() - 1_000),
    });

    // Cycle 1: Cloudinary succeeds ('ok') but MediaAsset.deleteOne fails transiently
    const destroySpy = mockDestroy({ result: 'ok' });
    const delSpy = vi
      .spyOn(MediaAsset, 'deleteOne')
      .mockRejectedValueOnce(new Error('Transient DB write failure'));

    const cycle1 = await recoverStuckMediaDeletions({
      batchSize: 5,
      now: t0,
      staleAfterMs: 60_000,
      maxAttempts: 5,
    });
    expect(cycle1.finalizeFailedCount).toBe(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);

    const stillDeleting = await MediaAsset.findById(asset._id).lean();
    expect(stillDeleting.status).toBe('DELETING');
    expect(stillDeleting.deleteAttemptCount).toBe(1);
    delSpy.mockRestore();

    // Cycle 2 after lease expires: Cloudinary now returns 'not found' -> idempotent DB delete
    destroySpy.mockResolvedValueOnce({ result: 'not found' });
    const cycle2 = await recoverStuckMediaDeletions({
      batchSize: 5,
      now: new Date(t0.getTime() + 65_000),
      staleAfterMs: 60_000,
      maxAttempts: 5,
    });
    expect(cycle2.deletedNotFoundCount).toBe(1);
    expect(await MediaAsset.exists({ _id: asset._id })).toBeNull();
  });

  it('never restores AVAILABLE on ambiguous Cloudinary error, backs off retries, enforces token fencing, and flags exhausted/definite failures', async () => {
    const t0 = new Date('2027-01-01T12:00:00.000Z');

    // 1. Ambiguous error schedules retry and preserves DELETING + deleteLastOutcomeAmbiguous
    const ambigAsset = await MediaAsset.create({
      publicId: 'dev/products/ambig-retry',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/ambig-retry.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'old-ambig',
      deleteLeaseExpiresAt: new Date(t0.getTime() - 1_000),
    });

    const destroySpy = mockDestroy(async () => {
      throw Object.assign(new Error('Gateway timeout'), { code: 'ETIMEDOUT' });
    });

    const run1 = await recoverStuckMediaDeletions({
      batchSize: 5,
      now: t0,
      staleAfterMs: 60_000,
      maxAttempts: 2,
    });
    expect(run1.retryScheduledCount).toBe(1);
    const after1 = await MediaAsset.findById(ambigAsset._id).lean();
    expect(after1.status).toBe('DELETING');
    expect(after1.deleteToken).toBeNull();
    expect(after1.deleteLeaseExpiresAt).toBeNull();
    expect(after1.deleteAttemptCount).toBe(1);
    expect(after1.deleteLastOutcomeAmbiguous).toBe(true);
    expect(after1.deleteLastErrorCode).toBe('ETIMEDOUT');
    expect(after1.deleteNextRetryAt.getTime()).toBeGreaterThan(t0.getTime());

    // Calling before deleteNextRetryAt must NOT retry
    const earlyRun = await recoverStuckMediaDeletions({
      batchSize: 5,
      now: new Date(t0.getTime() + 1_000),
      staleAfterMs: 60_000,
      maxAttempts: 2,
    });
    expect(earlyRun.scanned).toBe(0);
    expect(destroySpy).toHaveBeenCalledTimes(1);

    // Calling after deleteNextRetryAt hits maxAttempts (2/2) -> flagged for manual review
    const run2 = await recoverStuckMediaDeletions({
      batchSize: 5,
      now: new Date(after1.deleteNextRetryAt.getTime() + 1_000),
      staleAfterMs: 60_000,
      maxAttempts: 2,
    });
    expect(run2.manualReviewCount).toBe(1);
    const after2 = await MediaAsset.findById(ambigAsset._id).lean();
    expect(after2.status).toBe('DELETING');
    expect(after2.deleteNeedsManualReview).toBe(true);
    expect(after2.deleteLastOutcomeAmbiguous).toBe(true);
    expect(after2.deleteLastErrorCode).toBe('MAX_ATTEMPTS_EXHAUSTED');
    expect(after2.deleteNextRetryAt).toBeNull();

    // 2. Definite 403 error immediately flags manual review without retrying blindly
    const defAsset = await MediaAsset.create({
      publicId: 'dev/products/def-403',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/def-403.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'def-tok',
      deleteLeaseExpiresAt: new Date(t0.getTime() - 1_000),
    });
    destroySpy.mockRejectedValueOnce(
      Object.assign(new Error('Forbidden'), { http_code: 403 })
    );
    const defRun = await recoverStuckMediaDeletions({
      batchSize: 5,
      now: t0,
      staleAfterMs: 60_000,
      maxAttempts: 5,
    });
    expect(defRun.manualReviewCount).toBe(1);
    const dbDef = await MediaAsset.findById(defAsset._id).lean();
    expect(dbDef.status).toBe('DELETING');
    expect(dbDef.deleteNeedsManualReview).toBe(true);
    expect(dbDef.deleteLastOutcomeAmbiguous).toBe(false);
    expect(dbDef.deleteLastErrorCode).toBe('CLOUDINARY_HTTP_403');

    // 3. Crashed final attempt (attemptCount >= maxAttempts, expired lease) caught by flagExhaustedMediaDeletions
    const crashedFinal = await MediaAsset.create({
      publicId: 'dev/products/crashed-final',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/crashed-final.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'crashed-tok',
      deleteLeaseExpiresAt: new Date(t0.getTime() - 1_000),
      deleteAttemptCount: 5,
      deleteLastOutcomeAmbiguous: true,
    });
    const unexpiredFinal = await MediaAsset.create({
      publicId: 'dev/products/active-final',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/active-final.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'live-final-tok',
      deleteLeaseExpiresAt: new Date(t0.getTime() + 60_000),
      deleteAttemptCount: 5,
    });
    const flagged = await flagExhaustedMediaDeletions({
      now: t0,
      staleAfterMs: 60_000,
      maxAttempts: 5,
    });
    expect(flagged).toBe(1);
    const dbCrashed = await MediaAsset.findById(crashedFinal._id).lean();
    expect(dbCrashed.deleteNeedsManualReview).toBe(true);
    expect(dbCrashed.deleteLastOutcomeAmbiguous).toBe(true);
    expect(dbCrashed.deleteToken).toBeNull();
    expect((await MediaAsset.findById(unexpiredFinal._id).lean()).deleteToken).toBe('live-final-tok');

    // 4. Token fencing prevents an old worker from modifying/deleting a newer claim
    const fencedAsset = await MediaAsset.create({
      publicId: 'dev/products/fenced-asset',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/fenced-asset.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'old-expired',
      deleteLeaseExpiresAt: new Date(t0.getTime() - 1_000),
    });
    const claimA = await claimNextStuckMediaDeletion({
      assetId: fencedAsset._id,
      now: t0,
      staleAfterMs: 60_000,
      maxAttempts: 5,
    });
    expect(claimA).toBeTruthy();

    // Simulate claim A expiring and worker B reclaiming the record
    const tLater = new Date(t0.getTime() + 65_000);
    await MediaAsset.updateOne(
      { _id: fencedAsset._id },
      { $set: { deleteLeaseExpiresAt: new Date(tLater.getTime() - 1_000) } }
    );
    const claimB = await claimNextStuckMediaDeletion({
      assetId: fencedAsset._id,
      now: tLater,
      staleAfterMs: 60_000,
      maxAttempts: 5,
    });
    expect(claimB.deleteToken).not.toBe(claimA.deleteToken);

    // Stale worker A attempts to finalize — strictly fenced out
    const staleOutcome = await processClaimedStuckDeletion(claimA.doc, claimA.deleteToken, {
      now: tLater,
      maxAttempts: 5,
    });
    expect(staleOutcome.outcome).toBe('LEASE_LOST');
    const dbFenced = await MediaAsset.findById(fencedAsset._id).lean();
    expect(dbFenced.deleteToken).toBe(claimB.deleteToken);
  });

  it('registers recoverStuckMediaDeletions in the default scheduler and prevents overlapping runs', async () => {
    const stale = await MediaAsset.create({
      publicId: 'dev/products/sched-recover',
      url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/sched-recover.jpg',
      purpose: 'products',
      environment: 'dev',
      format: 'jpeg',
      width: 64,
      height: 64,
      bytes: 1024,
      status: 'DELETING',
      deleteToken: 'sched-old',
      deleteLeaseExpiresAt: new Date(Date.now() - 5_000),
    });

    let releaseDestroy;
    const destroyGate = new Promise((resolve) => {
      releaseDestroy = resolve;
    });
    const destroySpy = mockDestroy(async () => {
      await destroyGate;
      return { result: 'ok' };
    });

    const scheduler = createReconciliationScheduler({ intervalMs: 60_000, batchSize: 10 });
    const firstRun = scheduler.triggerRun();
    await new Promise((r) => setTimeout(r, 30));
    expect(await scheduler.triggerRun()).toEqual({ skipped: 'overlap' });

    releaseDestroy();
    const summary = await firstRun;
    await scheduler.stop();

    expect(summary.recoverStuckMediaDeletions).toBeDefined();
    expect(summary.recoverStuckMediaDeletions.deletedCount).toBe(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(await MediaAsset.exists({ _id: stale._id })).toBeNull();
  });
});

describe('Phase 6B.3.3.1 — Synchronous deleteImage() ambiguous-outcome safety', () => {
  it('keeps timed-out synchronous deletions in DELETING with ambiguous retry scheduling, then recovers cleanly via recoverStuckMediaDeletions()', async () => {
    const adminToken = await createToken('admin', 'sync-timeout@media.test');
    const asset = await registerAsset('dev/products/sync-timeout', 'products');

    const destroySpy = mockDestroy(async () => {
      throw Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' });
    });

    const before = Date.now();
    const res = await request(app)
      .delete('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicId: asset.publicId });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('MEDIA_DELETE_AMBIGUOUS');

    const afterSync = await MediaAsset.findById(asset._id).lean();
    expect(afterSync.status).toBe('DELETING');
    expect(afterSync.deleteToken).toBeNull();
    expect(afterSync.deleteLeaseExpiresAt).toBeNull();
    expect(afterSync.deleteAttemptCount).toBe(1);
    expect(afterSync.deleteLastOutcomeAmbiguous).toBe(true);
    expect(afterSync.deleteNeedsManualReview).toBe(false);
    expect(afterSync.deleteLastErrorCode).toBe('ETIMEDOUT');
    expect(afterSync.deleteNextRetryAt.getTime()).toBeGreaterThan(before);

    // Not eligible before deleteNextRetryAt
    const tooEarly = await recoverStuckMediaDeletions({
      batchSize: 5,
      now: new Date(before + 1_000),
      staleAfterMs: 300_000,
      maxAttempts: 5,
    });
    expect(tooEarly.scanned).toBe(0);
    expect(destroySpy).toHaveBeenCalledTimes(1);

    // Processed cleanly by recoverStuckMediaDeletions() once deleteNextRetryAt is due
    destroySpy.mockResolvedValueOnce({ result: 'not found' });
    const recovered = await recoverStuckMediaDeletions({
      batchSize: 5,
      now: new Date(afterSync.deleteNextRetryAt.getTime() + 1_000),
      staleAfterMs: 300_000,
      maxAttempts: 5,
    });
    expect(recovered.scanned).toBe(1);
    expect(recovered.deletedNotFoundCount).toBe(1);
    expect(await MediaAsset.exists({ _id: asset._id })).toBeNull();
  });

  it.each([
    ['ECONNRESET', Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }), 'ECONNRESET'],
    ['HTTP 502', Object.assign(new Error('Bad Gateway'), { http_code: 502 }), 'CLOUDINARY_HTTP_502'],
  ])('never restores AVAILABLE on synchronous %s failure', async (label, err, expectedCode) => {
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const adminToken = await createToken('admin', `sync-${slug}@media.test`);
    const asset = await registerAsset(`dev/products/sync-${slug}`, 'products');
    mockDestroy(async () => {
      throw err;
    });

    const res = await request(app)
      .delete('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicId: asset.publicId });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('MEDIA_DELETE_AMBIGUOUS');

    const dbAsset = await MediaAsset.findById(asset._id).lean();
    expect(dbAsset.status).toBe('DELETING');
    expect(dbAsset.deleteLastOutcomeAmbiguous).toBe(true);
    expect(dbAsset.deleteLastErrorCode).toBe(expectedCode);
    expect(dbAsset.deleteNextRetryAt).toBeInstanceOf(Date);
  });

  it('flags definite HTTP 403 rejection for manual review in DELETING without retry scheduling', async () => {
    const adminToken = await createToken('admin', 'sync-403@media.test');
    const asset = await registerAsset('dev/products/sync-403', 'products');
    mockDestroy(async () => {
      throw Object.assign(new Error('Forbidden'), { http_code: 403 });
    });

    const res = await request(app)
      .delete('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicId: asset.publicId });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('MEDIA_DELETE_FAILED');

    const dbAsset = await MediaAsset.findById(asset._id).lean();
    expect(dbAsset.status).toBe('DELETING');
    expect(dbAsset.deleteNeedsManualReview).toBe(true);
    expect(dbAsset.deleteLastOutcomeAmbiguous).toBe(false);
    expect(dbAsset.deleteLastErrorCode).toBe('CLOUDINARY_HTTP_403');
    expect(dbAsset.deleteToken).toBeNull();
    expect(dbAsset.deleteLeaseExpiresAt).toBeNull();
    expect(dbAsset.deleteNextRetryAt).toBeNull();
  });

  it('treats unexpected provider response as ambiguous and keeps record in DELETING', async () => {
    const adminToken = await createToken('admin', 'sync-unexpected@media.test');
    const asset = await registerAsset('dev/products/sync-unexpected', 'products');
    mockDestroy({ result: 'queued' });

    const res = await request(app)
      .delete('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicId: asset.publicId });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('MEDIA_DELETE_AMBIGUOUS');

    const dbAsset = await MediaAsset.findById(asset._id).lean();
    expect(dbAsset.status).toBe('DELETING');
    expect(dbAsset.deleteLastOutcomeAmbiguous).toBe(true);
    expect(dbAsset.deleteLastErrorCode).toBe('UNEXPECTED_PROVIDER_RESPONSE');
    expect(dbAsset.deleteNextRetryAt).toBeInstanceOf(Date);
  });

  it('removes registry record on confirmed ok and confirmed not found', async () => {
    const adminToken = await createToken('admin', 'sync-ok-nf@media.test');
    const okAsset = await registerAsset('dev/products/sync-ok', 'products');
    const nfAsset = await registerAsset('dev/products/sync-nf', 'products');

    const destroySpy = mockDestroy(async (publicId) =>
      publicId === okAsset.publicId ? { result: 'ok' } : { result: 'not found' }
    );

    const okRes = await request(app)
      .delete('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicId: okAsset.publicId });
    expect(okRes.status).toBe(200);
    expect(okRes.body.data).toEqual({ deleted: true, publicId: okAsset.publicId });
    expect(await MediaAsset.exists({ _id: okAsset._id })).toBeNull();

    const nfRes = await request(app)
      .delete('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicId: nfAsset.publicId });
    expect(nfRes.status).toBe(404);
    expect(nfRes.body.error.code).toBe('MEDIA_NOT_FOUND');
    expect(await MediaAsset.exists({ _id: nfAsset._id })).toBeNull();
    expect(destroySpy).toHaveBeenCalledTimes(2);
  });

  it('fences out an old synchronous delete request when a recovery worker has already reclaimed the asset', async () => {
    const adminToken = await createToken('admin', 'sync-fence@media.test');
    const asset = await registerAsset('dev/products/sync-fence', 'products');

    let enteredDestroy;
    const enteredPromise = new Promise((resolve) => {
      enteredDestroy = resolve;
    });
    let releaseDestroy;
    const destroyGate = new Promise((resolve) => {
      releaseDestroy = resolve;
    });

    mockDestroy(async () => {
      enteredDestroy();
      await destroyGate;
      throw Object.assign(new Error('timeout after reclaim'), { code: 'ETIMEDOUT' });
    });

    // 1. Start synchronous delete request and pause while Cloudinary call is in flight
    const syncDeletePromise = request(app)
      .delete('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ publicId: asset.publicId })
      .then((r) => r);

    await enteredPromise;

    const claimedBySync = await MediaAsset.findById(asset._id).lean();
    expect(claimedBySync.status).toBe('DELETING');
    expect(claimedBySync.deleteToken).toBeTruthy();

    // 2. Simulate sync request lease expiring and a recovery worker reclaiming the record
    const tLater = new Date(Date.now() + 10 * 60_000);
    await MediaAsset.updateOne(
      { _id: asset._id },
      { $set: { deleteLeaseExpiresAt: new Date(tLater.getTime() - 1_000) } }
    );
    const workerClaim = await claimNextStuckMediaDeletion({
      assetId: asset._id,
      now: tLater,
      staleAfterMs: 300_000,
      maxAttempts: 5,
    });
    expect(workerClaim.deleteToken).not.toBe(claimedBySync.deleteToken);

    // 3. Old synchronous request finally fails — MUST NOT overwrite worker's token or state
    releaseDestroy();
    const syncRes = await syncDeletePromise;
    expect(syncRes.status).toBe(409);
    expect(syncRes.body.error.code).toBe('MEDIA_DELETE_CONFLICT');

    const finalAsset = await MediaAsset.findById(asset._id).lean();
    expect(finalAsset.status).toBe('DELETING');
    expect(finalAsset.deleteToken).toBe(workerClaim.deleteToken);
    expect(finalAsset.deleteAttemptCount).toBe(2);
    expect(finalAsset.deleteLastOutcomeAmbiguous).toBe(false);
    expect(finalAsset.deleteNextRetryAt).toBeNull();
  });
});

describe('MEDIA-002 — Admin media listing API (GET /api/v1/admin/media)', () => {
  it('enforces admin-only RBAC and returns empty pagination envelope when no assets exist', async () => {
    const adminToken = await createToken('admin', 'list-admin@media.test');
    const staffToken = await createToken('staff', 'list-staff@media.test');
    const customerToken = await createToken('customer', 'list-cust@media.test');

    expect((await request(app).get('/api/v1/admin/media')).status).toBe(401);
    expect(
      (await request(app).get('/api/v1/admin/media').set('Authorization', `Bearer ${staffToken}`))
        .status
    ).toBe(403);
    expect(
      (
        await request(app)
          .get('/api/v1/admin/media')
          .set('Authorization', `Bearer ${customerToken}`)
      ).status
    ).toBe(403);

    const empty = await request(app)
      .get('/api/v1/admin/media')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(empty.status).toBe(200);
    expect(empty.body.success).toBe(true);
    expect(empty.body.data).toEqual([]);
    expect(empty.body.pagination).toEqual({
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    });
    expect(empty.body.meta.requestId).toBeTruthy();
  });

  it('supports pagination, purpose/status/needsManualReview filtering, environment scoping, and safe serialization', async () => {
    const adminToken = await createToken('admin', 'list-filter@media.test');

    await MediaAsset.create([
      {
        publicId: 'dev/products/p1',
        url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/p1.jpg',
        purpose: 'products',
        environment: 'dev',
        format: 'jpeg',
        width: 100,
        height: 100,
        bytes: 2048,
        status: 'AVAILABLE',
      },
      {
        publicId: 'dev/products/p2',
        url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/products/p2.jpg',
        purpose: 'products',
        environment: 'dev',
        format: 'png',
        width: 120,
        height: 120,
        bytes: 3072,
        status: 'DELETING',
        deleteToken: 'SUPER_SECRET_DELETE_TOKEN',
        deleteAttemptCount: 5,
        deleteNeedsManualReview: true,
        deleteLastOutcomeAmbiguous: true,
        deleteLastErrorCode: 'MAX_ATTEMPTS_EXHAUSTED',
      },
      {
        publicId: 'dev/categories/c1',
        url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/categories/c1.webp',
        purpose: 'categories',
        environment: 'dev',
        format: 'webp',
        width: 200,
        height: 200,
        bytes: 4096,
        status: 'AVAILABLE',
      },
      {
        publicId: 'dev/brands/b1',
        url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/dev/brands/b1.jpg',
        purpose: 'brands',
        environment: 'dev',
        format: 'jpeg',
        width: 80,
        height: 80,
        bytes: 1024,
        status: 'DELETING',
        deleteToken: 'ANOTHER_SECRET_TOKEN',
      },
      // Different environment — must NOT appear in dev admin listing
      {
        publicId: 'prod/products/hidden-prod',
        url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/prod/products/hidden-prod.jpg',
        purpose: 'products',
        environment: 'prod',
        format: 'jpeg',
        width: 100,
        height: 100,
        bytes: 2048,
        status: 'AVAILABLE',
      },
    ]);

    // 1. Pagination boundaries
    const page1 = await request(app)
      .get('/api/v1/admin/media?page=1&limit=2')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.pagination).toEqual({
      page: 1,
      limit: 2,
      total: 4,
      totalPages: 2,
      hasNext: true,
      hasPrev: false,
    });

    const page2 = await request(app)
      .get('/api/v1/admin/media?page=2&limit=2')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(page2.status).toBe(200);
    expect(page2.body.data).toHaveLength(2);
    expect(page2.body.pagination.hasNext).toBe(false);
    expect(page2.body.pagination.hasPrev).toBe(true);

    const outOfRange = await request(app)
      .get('/api/v1/admin/media?page=5&limit=2')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(outOfRange.status).toBe(200);
    expect(outOfRange.body.data).toEqual([]);
    expect(outOfRange.body.pagination.total).toBe(4);

    // 2. Purpose filtering
    const catOnly = await request(app)
      .get('/api/v1/admin/media?purpose=categories')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(catOnly.body.data).toHaveLength(1);
    expect(catOnly.body.data[0].publicId).toBe('dev/categories/c1');

    // 3. Status filtering
    const deletingOnly = await request(app)
      .get('/api/v1/admin/media?status=DELETING')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(deletingOnly.body.data).toHaveLength(2);
    expect(deletingOnly.body.data.every((item) => item.status === 'DELETING')).toBe(true);

    // 4. Combined filtering + safe serialization (never leaks deleteToken or _id)
    const combined = await request(app)
      .get('/api/v1/admin/media?purpose=products&status=DELETING&needsManualReview=true')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(combined.status).toBe(200);
    expect(combined.body.data).toHaveLength(1);
    const item = combined.body.data[0];
    expect(item.publicId).toBe('dev/products/p2');
    expect(item.status).toBe('DELETING');
    expect(item.deleteNeedsManualReview).toBe(true);
    expect(item.deleteAttemptCount).toBe(5);
    expect(item.deleteLastOutcomeAmbiguous).toBe(true);
    expect(item.deleteLastErrorCode).toBe('MAX_ATTEMPTS_EXHAUSTED');
    expect(item.id).toBeTruthy();
    expect(item._id).toBeUndefined();
    expect(item.deleteToken).toBeUndefined();
    expect(JSON.stringify(combined.body)).not.toContain('SUPER_SECRET_DELETE_TOKEN');
    expect(JSON.stringify(combined.body)).not.toContain('hidden-prod');
  });

  it('rejects invalid query parameters with 422', async () => {
    const adminToken = await createToken('admin', 'list-invalid@media.test');
    for (const qs of [
      'purpose=users',
      'status=ARCHIVED',
      'needsManualReview=yes',
      'page=0',
      'page=1.5',
      'limit=0',
      'limit=101',
      'limit=abc',
      'unknownParam=1',
    ]) {
      const res = await request(app)
        .get(`/api/v1/admin/media?${qs}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(res.status, `Expected 422 for ?${qs}`).toBe(422);
    }
  });
});
