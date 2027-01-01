import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { authenticate } from '../src/middleware/auth.js';
import {
  requireAdmin,
  requireCustomer,
  requireOwnership,
  requireStaffOrAdmin,
} from '../src/middleware/rbac.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

let app;

async function createUserAndToken(role, email) {
  const passwordHash = await bcrypt.hash('TestPassword123', 4);
  const user = await User.create({
    name: `${role} user`,
    email,
    passwordHash,
    role,
    isActive: true,
  });

  const loginRes = await request(app).post('/api/v1/auth/login').send({
    email,
    password: 'TestPassword123',
  });
  return { user, token: loginRes.body.data.accessToken };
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

describe('Role-based and object-level authorization', () => {
  it('allows only admin to access /admin/customers and /admin/settings', async () => {
    const customer = await createUserAndToken('customer', 'cust@example.com');
    const staff = await createUserAndToken('staff', 'staff@example.com');
    const admin = await createUserAndToken('admin', 'admin@example.com');

    for (const path of ['/api/v1/admin/customers', '/api/v1/admin/settings']) {
      expect((await request(app).get(path)).status).toBe(401);
      expect(
        (await request(app).get(path).set('Authorization', `Bearer ${customer.token}`)).status
      ).toBe(403);
      expect(
        (await request(app).get(path).set('Authorization', `Bearer ${staff.token}`)).status
      ).toBe(403);
      expect(
        (await request(app).get(path).set('Authorization', `Bearer ${admin.token}`)).status
      ).toBe(200);
    }

    // Staff cannot update settings
    const staffPatch = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', `Bearer ${staff.token}`)
      .send({ onlineReservationTtlMinutes: 30 });
    expect(staffPatch.status).toBe(403);
  });

  it('distinguishes authenticated, customer-only, staff+, admin-only, and ownership checks', async () => {
    const customerA = await createUserAndToken('customer', 'a@example.com');
    const customerB = await createUserAndToken('customer', 'b@example.com');
    const staff = await createUserAndToken('staff', 's@example.com');
    const admin = await createUserAndToken('admin', 'ad@example.com');

    // Minimal isolated test router to verify middleware contracts without adding Phase 2+ routes to the app
    const testApp = express();
    testApp.use(express.json());
    testApp.get('/any-auth', authenticate, (_req, res) => res.json({ ok: true }));
    testApp.get('/customer-only', authenticate, requireCustomer, (_req, res) =>
      res.json({ ok: true })
    );
    testApp.get('/staff-or-admin', authenticate, requireStaffOrAdmin, (_req, res) =>
      res.json({ ok: true })
    );
    testApp.get('/admin-only', authenticate, requireAdmin, (_req, res) =>
      res.json({ ok: true })
    );
    testApp.get(
      '/owned/:ownerId',
      authenticate,
      requireOwnership((req) => req.params.ownerId),
      (_req, res) => res.json({ ok: true })
    );
    testApp.use(errorHandler);

    // Any authenticated user
    for (const u of [customerA, staff, admin]) {
      expect(
        (await request(testApp).get('/any-auth').set('Authorization', `Bearer ${u.token}`)).status
      ).toBe(200);
    }

    // Customer-only blocks staff and admin
    expect(
      (await request(testApp).get('/customer-only').set('Authorization', `Bearer ${customerA.token}`))
        .status
    ).toBe(200);
    expect(
      (await request(testApp).get('/customer-only').set('Authorization', `Bearer ${staff.token}`))
        .status
    ).toBe(403);
    expect(
      (await request(testApp).get('/customer-only').set('Authorization', `Bearer ${admin.token}`))
        .status
    ).toBe(403);

    // Staff+ allows staff and admin, blocks customer
    expect(
      (
        await request(testApp)
          .get('/staff-or-admin')
          .set('Authorization', `Bearer ${customerA.token}`)
      ).status
    ).toBe(403);
    expect(
      (await request(testApp).get('/staff-or-admin').set('Authorization', `Bearer ${staff.token}`))
        .status
    ).toBe(200);
    expect(
      (await request(testApp).get('/staff-or-admin').set('Authorization', `Bearer ${admin.token}`))
        .status
    ).toBe(200);

    // Object-level ownership prevents cross-customer access
    expect(
      (
        await request(testApp)
          .get(`/owned/${customerA.user._id}`)
          .set('Authorization', `Bearer ${customerA.token}`)
      ).status
    ).toBe(200);
    expect(
      (
        await request(testApp)
          .get(`/owned/${customerA.user._id}`)
          .set('Authorization', `Bearer ${customerB.token}`)
      ).status
    ).toBe(403);
  });

  it('prevents users from escalating role via /auth/me PATCH', async () => {
    const customer = await createUserAndToken('customer', 'escalate@example.com');
    const res = await request(app)
      .patch('/api/v1/auth/me')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ name: 'Hacker', role: 'admin' });

    expect(res.status).toBe(422);
    const dbUser = await User.findById(customer.user._id);
    expect(dbUser.role).toBe('customer');
  });

  it('admin can disable a customer account and immediately invalidate their access', async () => {
    const customer = await createUserAndToken('customer', 'disableme@example.com');
    const admin = await createUserAndToken('admin', 'boss@example.com');

    const disableRes = await request(app)
      .patch(`/api/v1/admin/customers/${customer.user._id}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ isActive: false });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.data.isActive).toBe(false);

    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${customer.token}`);
    expect(meRes.status).toBe(401);
  });
});
