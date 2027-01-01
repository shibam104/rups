import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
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

describe('Categories module (Phase 2A)', () => {
  it('supports admin create, public listing/detail, tree format, update, and hides inactive categories publicly', async () => {
    const adminToken = await createToken('admin', 'admin@cat.test');

    const parentRes = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Skincare',
        slug: 'skincare',
        description: 'Face and body care',
        sortOrder: 1,
      });
    expect(parentRes.status).toBe(201);
    const parentId = parentRes.body.data.id;

    const childRes = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Serums',
        slug: 'serums',
        parentId,
        sortOrder: 2,
      });
    expect(childRes.status).toBe(201);
    const childId = childRes.body.data.id;

    const inactiveRes = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Hidden Category',
        slug: 'hidden-category',
        isActive: false,
      });
    expect(inactiveRes.status).toBe(201);

    // Public list excludes inactive
    const pubList = await request(app).get('/api/v1/categories');
    expect(pubList.status).toBe(200);
    expect(pubList.body.data.map((c) => c.slug)).toEqual(['skincare', 'serums']);

    // Tree format nests Serums under Skincare
    const tree = await request(app).get('/api/v1/categories?format=tree');
    expect(tree.status).toBe(200);
    expect(tree.body.data).toHaveLength(1);
    expect(tree.body.data[0].children).toHaveLength(1);
    expect(tree.body.data[0].children[0].slug).toBe('serums');

    // Public detail
    expect((await request(app).get('/api/v1/categories/skincare')).status).toBe(200);
    expect((await request(app).get('/api/v1/categories/hidden-category')).status).toBe(404);

    // Cannot deactivate parent while active child exists
    const deactivateParent = await request(app)
      .patch(`/api/v1/admin/categories/${parentId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    expect(deactivateParent.status).toBe(409);
    expect(deactivateParent.body.error.code).toBe('CATEGORY_HAS_ACTIVE_CHILDREN');

    // Deactivate child first, then parent succeeds
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/categories/${childId}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ isActive: false })
      ).status
    ).toBe(200);
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/categories/${parentId}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ isActive: false })
      ).status
    ).toBe(200);

    // Admin can still see all inactive categories
    const adminList = await request(app)
      .get('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminList.status).toBe(200);
    expect(adminList.body.data).toHaveLength(3);
  });

  it('rejects duplicate slugs, invalid parents, self-parenting, and circular hierarchies', async () => {
    const adminToken = await createToken('admin', 'admin2@cat.test');

    const a = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Lips', slug: 'lips' })
    ).body.data;

    // Duplicate slug
    const dup = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Lips Alt', slug: 'lips' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_SLUG');

    // Non-existent parent
    const missingParent = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Orphan',
        slug: 'orphan',
        parentId: new mongoose.Types.ObjectId().toString(),
      });
    expect(missingParent.status).toBe(400);
    expect(missingParent.body.error.code).toBe('PARENT_CATEGORY_NOT_FOUND');

    // Self-parenting
    const selfParent = await request(app)
      .patch(`/api/v1/admin/categories/${a.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentId: a.id });
    expect(selfParent.status).toBe(400);
    expect(selfParent.body.error.code).toBe('INVALID_CATEGORY_PARENT');

    // Multi-level circular hierarchy: A -> B -> C, then try A.parentId = C
    const b = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Lipsticks', slug: 'lipsticks', parentId: a.id })
    ).body.data;

    const c = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Matte Lipsticks', slug: 'matte-lipsticks', parentId: b.id })
    ).body.data;

    const cycle = await request(app)
      .patch(`/api/v1/admin/categories/${a.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentId: c.id });
    expect(cycle.status).toBe(400);
    expect(cycle.body.error.code).toBe('CIRCULAR_CATEGORY_HIERARCHY');

    // Cannot delete category that still has children
    const delParent = await request(app)
      .delete(`/api/v1/admin/categories/${a.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delParent.status).toBe(409);
    expect(delParent.body.error.code).toBe('CATEGORY_HAS_CHILDREN');
  });

  it('denies staff, customer, and unauthenticated users from admin category endpoints', async () => {
    const customerToken = await createToken('customer', 'cust@cat.test');
    const staffToken = await createToken('staff', 'staff@cat.test');

    expect((await request(app).get('/api/v1/admin/categories')).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/categories')
          .set('Authorization', `Bearer ${customerToken}`)
          .send({ name: 'Eyes', slug: 'eyes' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/categories')
          .set('Authorization', `Bearer ${staffToken}`)
          .send({ name: 'Eyes', slug: 'eyes' })
      ).status
    ).toBe(403);
  });

  it('rejects invalid ObjectIds and unknown payload fields', async () => {
    const adminToken = await createToken('admin', 'admin3@cat.test');

    const badId = await request(app)
      .get('/api/v1/admin/categories/not-an-object-id')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(badId.status).toBe(422);
    expect(badId.body.error.code).toBe('VALIDATION_ERROR');

    const badBody = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Valid', slug: 'valid-cat', unexpectedField: true });
    expect(badBody.status).toBe(422);
    expect(badBody.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('enforces active-parent invariant across creation, activation, reassignment, and reactivation', async () => {
    const adminToken = await createToken('admin', 'admin4@cat.test');

    // Create inactive root
    const inactiveRoot = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Inactive Root', slug: 'inactive-root', isActive: false })
    ).body.data;

    // 1. Creating an active child under an inactive parent is rejected (409)
    const activeUnderInactive = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Active Child',
        slug: 'active-child',
        parentId: inactiveRoot.id,
        isActive: true,
      });
    expect(activeUnderInactive.status).toBe(409);
    expect(activeUnderInactive.body.error.code).toBe('INACTIVE_PARENT_CATEGORY');

    // Creating an inactive child under an inactive parent is allowed
    const inactiveChild = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Inactive Child',
          slug: 'inactive-child',
          parentId: inactiveRoot.id,
          isActive: false,
        })
    ).body.data;

    // 2. Activating a child under an inactive parent is rejected (409)
    const activateChild = await request(app)
      .patch(`/api/v1/admin/categories/${inactiveChild.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: true });
    expect(activateChild.status).toBe(409);
    expect(activateChild.body.error.code).toBe('INACTIVE_PARENT_CATEGORY');

    // 3. Reassigning an active category to an inactive parent is rejected (409)
    const activeOther = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Active Other', slug: 'active-other', isActive: true })
    ).body.data;

    const reassign = await request(app)
      .patch(`/api/v1/admin/categories/${activeOther.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentId: inactiveRoot.id });
    expect(reassign.status).toBe(409);
    expect(reassign.body.error.code).toBe('INACTIVE_PARENT_CATEGORY');

    // 4. Reactivating root first allows activating its child afterward
    const reactivateRoot = await request(app)
      .patch(`/api/v1/admin/categories/${inactiveRoot.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: true });
    expect(reactivateRoot.status).toBe(200);

    const activateChildOk = await request(app)
      .patch(`/api/v1/admin/categories/${inactiveChild.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: true });
    expect(activateChildOk.status).toBe(200);

    // 5. Deactivating parent with active descendant is rejected (409)
    const deactivateRoot = await request(app)
      .patch(`/api/v1/admin/categories/${inactiveRoot.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    expect(deactivateRoot.status).toBe(409);
    expect(deactivateRoot.body.error.code).toBe('CATEGORY_HAS_ACTIVE_CHILDREN');
  });

  it('serializes tree nodes consistently without exposing _id', async () => {
    const adminToken = await createToken('admin', 'admin5@cat.test');

    const root = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Makeup', slug: 'makeup', sortOrder: 1 })
    ).body.data;

    const child = (
      await request(app)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Face', slug: 'face', parentId: root.id, sortOrder: 1 })
    ).body.data;

    await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Foundations', slug: 'foundations', parentId: child.id, sortOrder: 1 });

    const treeRes = await request(app).get('/api/v1/categories?format=tree');
    expect(treeRes.status).toBe(200);
    expect(treeRes.body.data).toHaveLength(1);

    const expectedKeys = [
      'id',
      'name',
      'slug',
      'description',
      'parentId',
      'image',
      'sortOrder',
      'isActive',
      'createdAt',
      'updatedAt',
      'children',
    ].sort();

    function assertNodeShape(node) {
      expect(node._id).toBeUndefined();
      expect(Object.keys(node).sort()).toEqual(expectedKeys);
      expect(Array.isArray(node.children)).toBe(true);
      for (const c of node.children) {
        assertNodeShape(c);
      }
    }

    assertNodeShape(treeRes.body.data[0]);
    expect(treeRes.body.data[0].children[0].slug).toBe('face');
    expect(treeRes.body.data[0].children[0].children[0].slug).toBe('foundations');
  });
});
