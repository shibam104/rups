import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { MediaAsset } from '../src/modules/media/mediaAsset.model.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

async function createToken(role, email) {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  await User.create({
    name: `${role} user`,
    email,
    passwordHash,
    role,
    isActive: true,
  });
  const res = await request(app).post('/api/v1/auth/login').send({
    email,
    password: 'TestPassword123',
  });
  return res.body.data.accessToken;
}

beforeAll(async () => {
  await startTestDB();
  app = createApp();
});

beforeEach(async () => {
  await clearTestDB();
});

afterAll(async () => {
  await stopTestDB();
});

describe('Brands module (Phase 2A)', () => {
  it('supports admin create, public listing/detail, update, deactivation, and hides inactive brands publicly', async () => {
    const adminToken = await createToken('admin', 'admin@brand.test');

    const logoPublicId = 'dev/brands/lumiere';
    const logoUrl = `https://res.cloudinary.com/demo-cloud/image/upload/v1/${logoPublicId}.jpg`;
    await MediaAsset.create({
      publicId: logoPublicId,
      url: logoUrl,
      purpose: 'brands',
      environment: 'dev',
      format: 'jpeg',
      width: 200,
      height: 200,
      bytes: 1024,
      status: 'AVAILABLE',
    });

    const created = await request(app)
      .post('/api/v1/admin/brands')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Lumiere Cosmetics',
        slug: 'lumiere-cosmetics',
        description: 'Everyday luxury makeup',
        logo: {
          url: logoUrl,
          publicId: logoPublicId,
        },
      });
    expect(created.status).toBe(201);
    const brandId = created.body.data.id;

    const inactive = await request(app)
      .post('/api/v1/admin/brands')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Archived Brand',
        slug: 'archived-brand',
        isActive: false,
      });
    expect(inactive.status).toBe(201);

    // Public list excludes inactive
    const pubList = await request(app).get('/api/v1/brands');
    expect(pubList.status).toBe(200);
    expect(pubList.body.data.map((b) => b.slug)).toEqual(['lumiere-cosmetics']);

    // Public detail
    const detail = await request(app).get('/api/v1/brands/lumiere-cosmetics');
    expect(detail.status).toBe(200);
    expect(detail.body.data.logo.publicId).toBe('dev/brands/lumiere');
    expect((await request(app).get('/api/v1/brands/archived-brand')).status).toBe(404);

    // Admin update & deactivate
    const updated = await request(app)
      .patch(`/api/v1/admin/brands/${brandId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ description: 'Updated description', isActive: false });
    expect(updated.status).toBe(200);
    expect(updated.body.data.isActive).toBe(false);

    expect((await request(app).get('/api/v1/brands')).body.data).toHaveLength(0);

    // Admin list still includes both with pagination
    const adminList = await request(app)
      .get('/api/v1/admin/brands')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminList.status).toBe(200);
    expect(adminList.body.data).toHaveLength(2);
    expect(adminList.body.pagination.total).toBe(2);
  });

  it('rejects duplicate slug and case-insensitive duplicate brand name', async () => {
    const adminToken = await createToken('admin', 'admin2@brand.test');

    const first = await request(app)
      .post('/api/v1/admin/brands')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Velvet Glow', slug: 'velvet-glow' });
    expect(first.status).toBe(201);

    const dupSlug = await request(app)
      .post('/api/v1/admin/brands')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Other Brand', slug: 'velvet-glow' });
    expect(dupSlug.status).toBe(409);
    expect(dupSlug.body.error.code).toBe('DUPLICATE_SLUG');

    const dupName = await request(app)
      .post('/api/v1/admin/brands')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'velvet glow', slug: 'velvet-glow-2' });
    expect(dupName.status).toBe(409);
    expect(dupName.body.error.code).toBe('DUPLICATE_NAME');
  });

  it('denies staff, customer, and unauthenticated users from admin brand endpoints', async () => {
    const customerToken = await createToken('customer', 'cust@brand.test');
    const staffToken = await createToken('staff', 'staff@brand.test');

    expect((await request(app).get('/api/v1/admin/brands')).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/brands')
          .set('Authorization', `Bearer ${customerToken}`)
          .send({ name: 'Test', slug: 'test' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/brands')
          .set('Authorization', `Bearer ${staffToken}`)
          .send({ name: 'Test', slug: 'test' })
      ).status
    ).toBe(403);
  });

  it('rejects invalid ObjectIds, malformed slugs, and unknown fields', async () => {
    const adminToken = await createToken('admin', 'admin3@brand.test');

    expect(
      (
        await request(app)
          .get('/api/v1/admin/brands/bad-id')
          .set('Authorization', `Bearer ${adminToken}`)
      ).status
    ).toBe(422);

    expect(
      (
        await request(app)
          .post('/api/v1/admin/brands')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ name: 'Bad Slug', slug: 'Not Valid Slug!' })
      ).status
    ).toBe(422);

    expect(
      (
        await request(app)
          .post('/api/v1/admin/brands')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ name: 'Mass Assign', slug: 'mass-assign', role: 'admin' })
      ).status
    ).toBe(422);
  });
});
