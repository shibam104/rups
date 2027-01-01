import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { resetEnvCache } from '../src/config/env.js';
import { User } from '../src/modules/users/user.model.js';
import { RefreshToken } from '../src/modules/auth/refreshToken.model.js';
import {
  clearTestDB,
  extractCookieValue,
  getCookieHeader,
  startTestDB,
  stopTestDB,
} from './setup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let app;

async function createAccount(role, email, password = 'StrongPassword123') {
  const passwordHash = await bcrypt.hash(password, 4);
  return User.create({
    name: `${role} user`,
    email,
    phone: '9876543210',
    passwordHash,
    role,
    isActive: true,
  });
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

describe('AUTH-001 — Storefront and Admin session/cookie isolation', () => {
  it('maintains fully isolated cookies, rotation, reuse detection, and logout in a single browser jar', async () => {
    await createAccount('customer', 'cust@iso.test');
    await createAccount('admin', 'admin@iso.test');

    // Admin namespace does NOT expose /register
    const regAdmin = await request(app).post('/api/v1/auth/admin/register').send({
      name: 'Nope',
      email: 'nope@iso.test',
      password: 'StrongPassword123',
    });
    expect(regAdmin.status).toBe(404);

    // Role boundaries enforced on login namespaces
    expect(
      (
        await request(app).post('/api/v1/auth/admin/login').send({
          email: 'cust@iso.test',
          password: 'StrongPassword123',
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app).post('/api/v1/auth/storefront/login').send({
          email: 'admin@iso.test',
          password: 'StrongPassword123',
        })
      ).status
    ).toBe(403);

    // Single browser cookie jar logging into BOTH storefront and admin
    const browserAgent = request.agent(app);

    const sfLogin = await browserAgent
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'cust@iso.test', password: 'StrongPassword123' });
    expect(sfLogin.status).toBe(200);
    const sfSetCookie = sfLogin.headers['set-cookie'][0];
    expect(sfSetCookie).toMatch(/^sf_refresh_token=/);
    expect(sfSetCookie).toMatch(/Path=\/api\/v1\/auth\/storefront/i);
    expect(sfSetCookie).toMatch(/HttpOnly/i);
    expect(sfSetCookie).toMatch(/SameSite=Lax/i);
    expect(sfSetCookie).not.toMatch(/Domain=/i);

    const admLogin = await browserAgent
      .post('/api/v1/auth/admin/login')
      .set('Origin', 'http://localhost:5174')
      .send({ email: 'admin@iso.test', password: 'StrongPassword123' });
    expect(admLogin.status).toBe(200);
    const admSetCookie = admLogin.headers['set-cookie'][0];
    expect(admSetCookie).toMatch(/^adm_refresh_token=/);
    expect(admSetCookie).toMatch(/Path=\/api\/v1\/auth\/admin/i);
    expect(admSetCookie).toMatch(/HttpOnly/i);
    expect(admSetCookie).toMatch(/SameSite=Lax/i);
    expect(admSetCookie).not.toMatch(/Domain=/i);

    const sfCookie1 = getCookieHeader(sfLogin.headers['set-cookie'], 'sf_refresh_token');
    const admCookie1 = getCookieHeader(admLogin.headers['set-cookie'], 'adm_refresh_token');
    const sfRaw1 = extractCookieValue(sfLogin.headers['set-cookie'], 'sf_refresh_token');

    // Cross-scope token presentation MUST fail without revoking storefront session
    const crossRefresh = await request(app)
      .post('/api/v1/auth/admin/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', `adm_refresh_token=${sfRaw1}`);
    expect(crossRefresh.status).toBe(401);
    expect(crossRefresh.body.error.code).toBe('INVALID_REFRESH_TOKEN');

    const crossLogout = await request(app)
      .post('/api/v1/auth/admin/logout')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', `adm_refresh_token=${sfRaw1}`);
    expect(crossLogout.status).toBe(204);

    // Independent refresh rotation in same jar
    const sfRefresh1 = await browserAgent
      .post('/api/v1/auth/storefront/refresh')
      .set('Origin', 'http://localhost:5173');
    expect(sfRefresh1.status).toBe(200);
    expect(sfRefresh1.body.data.user.role).toBe('customer');
    const sfCookie2 = getCookieHeader(sfRefresh1.headers['set-cookie'], 'sf_refresh_token');
    expect(sfCookie2).not.toBe(sfCookie1);

    // Admin session stays completely unaffected and refreshes independently
    const admRefresh1 = await browserAgent
      .post('/api/v1/auth/admin/refresh')
      .set('Origin', 'http://localhost:5174');
    expect(admRefresh1.status).toBe(200);
    expect(admRefresh1.body.data.user.role).toBe('admin');
    const admCookie2 = getCookieHeader(admRefresh1.headers['set-cookie'], 'adm_refresh_token');
    expect(admCookie2).not.toBe(admCookie1);

    // Independent logout clears storefront cookie with matching attributes and keeps admin active
    const sfLogout = await browserAgent
      .post('/api/v1/auth/storefront/logout')
      .set('Origin', 'http://localhost:5173');
    expect(sfLogout.status).toBe(204);
    const clearedSf = sfLogout.headers['set-cookie'][0];
    expect(clearedSf).toMatch(/^sf_refresh_token=;/);
    expect(clearedSf).toMatch(/Path=\/api\/v1\/auth\/storefront/i);
    expect(clearedSf).toMatch(/HttpOnly/i);
    expect(clearedSf).toMatch(/SameSite=Lax/i);

    const admRefreshAfterSfLogout = await browserAgent
      .post('/api/v1/auth/admin/refresh')
      .set('Origin', 'http://localhost:5174');
    expect(admRefreshAfterSfLogout.status).toBe(200);

    // Reuse detection within storefront does NOT affect admin session
    const sfRelogin = await browserAgent
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'cust@iso.test', password: 'StrongPassword123' });
    const oldSfCookie = getCookieHeader(sfRelogin.headers['set-cookie'], 'sf_refresh_token');
    await browserAgent
      .post('/api/v1/auth/storefront/refresh')
      .set('Origin', 'http://localhost:5173');

    const replay = await request(app)
      .post('/api/v1/auth/storefront/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', oldSfCookie);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    // Admin session in the SAME browser jar still works!
    const admStillValid = await browserAgent
      .post('/api/v1/auth/admin/refresh')
      .set('Origin', 'http://localhost:5174');
    expect(admStillValid.status).toBe(200);
    expect(admCookie2).toBeTruthy();
  });

  it('revokes BOTH storefront and admin refresh tokens for the same user on password change without affecting other users', async () => {
    const dualUser = await createAccount('admin', 'dual@iso.test', 'OldPassword123');
    const otherCustomer = await createAccount('customer', 'other@iso.test', 'OtherPass123');

    const admLogin = await request(app)
      .post('/api/v1/auth/admin/login')
      .send({ email: 'dual@iso.test', password: 'OldPassword123' });
    const admCookie = getCookieHeader(admLogin.headers['set-cookie'], 'adm_refresh_token');

    // Simulate an existing storefront-scoped token belonging to the same user (e.g. role change)
    await RefreshToken.create({
      userId: dualUser._id,
      appScope: 'storefront',
      tokenHash: 'a'.repeat(64),
      familyId: 'fam-sf-dual',
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    const otherLogin = await request(app)
      .post('/api/v1/auth/storefront/login')
      .send({ email: 'other@iso.test', password: 'OtherPass123' });
    const otherCookie = getCookieHeader(otherLogin.headers['set-cookie'], 'sf_refresh_token');

    const cpRes = await request(app)
      .post('/api/v1/auth/admin/change-password')
      .set('Authorization', `Bearer ${admLogin.body.data.accessToken}`)
      .send({ currentPassword: 'OldPassword123', newPassword: 'NewPassword456' });
    expect(cpRes.status).toBe(200);
    expect(cpRes.headers['set-cookie'][0]).toMatch(/^adm_refresh_token=;/);
    expect(cpRes.headers['set-cookie'][0]).toMatch(/Path=\/api\/v1\/auth\/admin/i);

    // Every scope for dualUser revoked
    const activeDual = await RefreshToken.countDocuments({
      userId: dualUser._id,
      revokedAt: null,
    });
    expect(activeDual).toBe(0);
    expect((await request(app).post('/api/v1/auth/admin/refresh').set('X-Requested-With', 'fetch').set('Cookie', admCookie)).status).toBe(401);

    // Other user untouched
    const activeOther = await RefreshToken.countDocuments({
      userId: otherCustomer._id,
      revokedAt: null,
    });
    expect(activeOther).toBe(1);
    expect(
      (await request(app).post('/api/v1/auth/storefront/refresh').set('X-Requested-With', 'fetch').set('Cookie', otherCookie)).status
    ).toBe(200);
  });

  it('enforces exact per-app Origin allowlists and credentialed CORS headers', async () => {
    await createAccount('customer', 'cors@iso.test');
    await createAccount('admin', 'corsadmin@iso.test');

    // Exact CORS reflection (never wildcard) + credentials
    const preflight = await request(app)
      .options('/api/v1/auth/storefront/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(preflight.headers['access-control-allow-origin']).not.toBe('*');
    expect(preflight.headers['access-control-allow-credentials']).toBe('true');

    // Cross-app Origin rejected
    const sfToAdmin = await request(app)
      .post('/api/v1/auth/admin/refresh')
      .set('Origin', 'http://localhost:5173');
    expect(sfToAdmin.status).toBe(403);
    expect(sfToAdmin.body.error.code).toBe('CORS_ORIGIN_DENIED');

    const adminToSf = await request(app)
      .post('/api/v1/auth/storefront/refresh')
      .set('Origin', 'http://localhost:5174');
    expect(adminToSf.status).toBe(403);
    expect(adminToSf.body.error.code).toBe('CORS_ORIGIN_DENIED');

    // Unknown Origin rejected
    const evil = await request(app)
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'https://evil.example.com')
      .send({ email: 'cors@iso.test', password: 'StrongPassword123' });
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe('CORS_ORIGIN_DENIED');
  });

  it('enforces app-specific roles on protected routes (authenticate before RBAC) while preserving legacy dev/test compatibility', async () => {
    const customer = await createAccount('customer', 'rbac-cust@iso.test');
    const staff = await createAccount('staff', 'rbac-staff@iso.test');
    const admin = await createAccount('admin', 'rbac-admin@iso.test');

    const custLogin = await request(app)
      .post('/api/v1/auth/storefront/login')
      .send({ email: 'rbac-cust@iso.test', password: 'StrongPassword123' });
    const staffLogin = await request(app)
      .post('/api/v1/auth/admin/login')
      .send({ email: 'rbac-staff@iso.test', password: 'StrongPassword123' });
    const admLogin = await request(app)
      .post('/api/v1/auth/admin/login')
      .send({ email: 'rbac-admin@iso.test', password: 'StrongPassword123' });

    const custToken = custLogin.body.data.accessToken;
    const staffToken = staffLogin.body.data.accessToken;
    const admToken = admLogin.body.data.accessToken;
    const custCookie = getCookieHeader(custLogin.headers['set-cookie'], 'sf_refresh_token');

    // Unauthenticated requests still hit authenticate -> 401 before RBAC
    expect((await request(app).get('/api/v1/auth/storefront/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/admin/me')).status).toBe(401);

    // Customer token denied on ALL protected admin auth routes
    for (const [method, url, body] of [
      ['get', '/api/v1/auth/admin/me'],
      ['patch', '/api/v1/auth/admin/me', { name: 'Hacked Name' }],
      [
        'post',
        '/api/v1/auth/admin/change-password',
        { currentPassword: 'StrongPassword123', newPassword: 'NewPassword999' },
      ],
    ]) {
      const req = request(app)[method](url).set('Authorization', `Bearer ${custToken}`);
      const res = body ? await req.send(body) : await req;
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }

    // Customer password and refresh token untouched after blocked admin change-password attempt
    expect(
      (
        await request(app)
          .post('/api/v1/auth/storefront/refresh')
          .set('X-Requested-With', 'fetch')
          .set('Cookie', custCookie)
      ).status
    ).toBe(200);
    expect((await User.findById(customer._id).lean()).name).toBe('customer user');

    // Staff & Admin tokens denied on ALL protected storefront auth routes
    for (const [token, userId] of [
      [staffToken, staff._id],
      [admToken, admin._id],
    ]) {
      for (const [method, url, body] of [
        ['get', '/api/v1/auth/storefront/me'],
        ['patch', '/api/v1/auth/storefront/me', { name: 'Cross App' }],
        [
          'post',
          '/api/v1/auth/storefront/change-password',
          { currentPassword: 'StrongPassword123', newPassword: 'NewPassword999' },
        ],
      ]) {
        const req = request(app)[method](url).set('Authorization', `Bearer ${token}`);
        const res = body ? await req.send(body) : await req;
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
      expect((await User.findById(userId).lean()).name).not.toBe('Cross App');
    }

    // Authorized calls succeed on matching namespaces
    expect(
      (
        await request(app)
          .get('/api/v1/auth/storefront/me')
          .set('Authorization', `Bearer ${custToken}`)
      ).status
    ).toBe(200);
    expect(
      (
        await request(app)
          .get('/api/v1/auth/admin/me')
          .set('Authorization', `Bearer ${staffToken}`)
      ).status
    ).toBe(200);
    expect(
      (
        await request(app)
          .get('/api/v1/auth/admin/me')
          .set('Authorization', `Bearer ${admToken}`)
      ).status
    ).toBe(200);

    // Legacy compatibility preserved in test environment
    expect(
      (await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${custToken}`)).status
    ).toBe(200);
    expect(
      (await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${admToken}`)).status
    ).toBe(200);
  });

  it('disables legacy /api/v1/auth routes in production and staging (404) while keeping isolated namespaces available', async () => {
    await createAccount('customer', 'prod-cust@iso.test');
    await createAccount('admin', 'prod-admin@iso.test');

    const prevEnv = { ...process.env };
    try {
      // Development keeps legacy routes mounted
      process.env.NODE_ENV = 'development';
      resetEnvCache();
      const devApp = createApp();
      const devLegacy = await request(devApp)
        .post('/api/v1/auth/login')
        .send({ email: 'prod-cust@iso.test', password: 'StrongPassword123' });
      expect(devLegacy.status).toBe(200);
      expect(devLegacy.headers['set-cookie'][0]).toMatch(/^refresh_token=/);

      // Production disables ALL legacy /api/v1/auth/* endpoints with standard 404 NOT_FOUND
      process.env.NODE_ENV = 'production';
      process.env.TRUST_PROXY = '1';
      process.env.COOKIE_SECURE = 'true';
      process.env.MONGODB_URI =
        'mongodb+srv://user:pass@cluster0.example.mongodb.net/cosmetics?retryWrites=true&w=majority';
      process.env.STOREFRONT_ORIGIN = 'https://shop.example-cosmetics.com';
      process.env.ADMIN_ORIGIN = 'https://admin.example-cosmetics.com';
      process.env.RAZORPAY_KEY_ID = 'rzp_live_dummy_key_id';
      process.env.RAZORPAY_TIMEOUT_MS = '10000';
      process.env.BCRYPT_ROUNDS = '12';
      process.env.EMAIL_ENABLED = 'true';
      process.env.EMAIL_API_KEY = 're_live_dummy_key_12345';
      process.env.EMAIL_FROM_ADDRESS = 'orders@example-cosmetics.com';
      resetEnvCache();
      const prodApp = createApp();

      for (const [method, url, body] of [
        ['post', '/api/v1/auth/register', { name: 'A', email: 'a@b.test', password: 'Password123' }],
        ['post', '/api/v1/auth/login', { email: 'prod-cust@iso.test', password: 'StrongPassword123' }],
        ['post', '/api/v1/auth/refresh'],
        ['post', '/api/v1/auth/logout'],
        ['get', '/api/v1/auth/me'],
        ['patch', '/api/v1/auth/me', { name: 'No' }],
        ['post', '/api/v1/auth/change-password', { currentPassword: 'a', newPassword: 'b' }],
      ]) {
        const req = request(prodApp)[method](url);
        const res = body ? await req.send(body) : await req;
        expect(res.status, `Expected 404 for ${method.toUpperCase()} ${url}`).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
      }

      // Storefront and Admin isolated namespaces remain fully operational in production
      const prodSf = await request(prodApp)
        .post('/api/v1/auth/storefront/login')
        .set('Origin', 'https://shop.example-cosmetics.com')
        .send({ email: 'prod-cust@iso.test', password: 'StrongPassword123' });
      expect(prodSf.status).toBe(200);
      expect(prodSf.headers['set-cookie'][0]).toMatch(/^sf_refresh_token=/);
      expect(prodSf.headers['set-cookie'][0]).toMatch(/Secure/i);

      const prodAdm = await request(prodApp)
        .post('/api/v1/auth/admin/login')
        .set('Origin', 'https://admin.example-cosmetics.com')
        .send({ email: 'prod-admin@iso.test', password: 'StrongPassword123' });
      expect(prodAdm.status).toBe(200);
      expect(prodAdm.headers['set-cookie'][0]).toMatch(/^adm_refresh_token=/);
      expect(prodAdm.headers['set-cookie'][0]).toMatch(/Secure/i);

      // Staging also disables legacy /api/v1/auth/* endpoints
      process.env.NODE_ENV = 'staging';
      resetEnvCache();
      const stagingApp = createApp();
      const stageLegacy = await request(stagingApp)
        .post('/api/v1/auth/login')
        .send({ email: 'prod-cust@iso.test', password: 'StrongPassword123' });
      expect(stageLegacy.status).toBe(404);
      expect(stageLegacy.body.error.code).toBe('NOT_FOUND');
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in prevEnv)) delete process.env[key];
      }
      Object.assign(process.env, prevEnv);
      resetEnvCache();
    }
  });
});

describe('DEPLOY-003 — Proxy trust and staging Secure cookie handling', () => {
  it('respects explicit TRUST_PROXY hop count and ignores forwarded headers when TRUST_PROXY=false', async () => {
    const prevEnv = {
      TRUST_PROXY: process.env.TRUST_PROXY,
      NODE_ENV: process.env.NODE_ENV,
      COOKIE_SECURE: process.env.COOKIE_SECURE,
      STOREFRONT_ORIGIN: process.env.STOREFRONT_ORIGIN,
      ADMIN_ORIGIN: process.env.ADMIN_ORIGIN,
    };

    try {
      // 1. TRUST_PROXY=false ignores X-Forwarded-Proto & X-Forwarded-For
      process.env.TRUST_PROXY = 'false';
      resetEnvCache();
      const untrustedApp = createApp();
      expect(untrustedApp.get('trust proxy')).toBe(false);

      // 2. TRUST_PROXY=1 + HTTPS staging enables Secure cookies and trusts exactly 1 hop
      process.env.NODE_ENV = 'staging';
      process.env.TRUST_PROXY = '1';
      delete process.env.COOKIE_SECURE;
      process.env.STOREFRONT_ORIGIN = 'https://shop-staging.example.com';
      process.env.ADMIN_ORIGIN = 'https://admin-staging.example.com';
      resetEnvCache();
      const stagingApp = createApp();
      expect(stagingApp.get('trust proxy')).toBe(1);

      // Directly test forwarded-protocol & hop resolution with Express's configured trust proxy
      const express = (await import('express')).default;
      const probe = express();
      probe.set('trust proxy', stagingApp.get('trust proxy'));
      probe.get('/probe', (req, res) =>
        res.json({ secure: req.secure, protocol: req.protocol, ip: req.ip })
      );
      const trustedRes = await request(probe)
        .get('/probe')
        .set('X-Forwarded-Proto', 'https')
        .set('X-Forwarded-For', '198.51.100.99, 203.0.113.10');
      expect(trustedRes.body.secure).toBe(true);
      expect(trustedRes.body.protocol).toBe('https');
      // With 1 hop, the immediate client IP before the proxy is 203.0.113.10 (not spoofed 198.51.100.99)
      expect(trustedRes.body.ip).toBe('203.0.113.10');

      const untrustedProbe = express();
      untrustedProbe.set('trust proxy', untrustedApp.get('trust proxy'));
      untrustedProbe.get('/probe', (req, res) =>
        res.json({ secure: req.secure, protocol: req.protocol, ip: req.ip })
      );
      const ignoredRes = await request(untrustedProbe)
        .get('/probe')
        .set('X-Forwarded-Proto', 'https')
        .set('X-Forwarded-For', '203.0.113.10');
      expect(ignoredRes.body.secure).toBe(false);
      expect(ignoredRes.body.protocol).toBe('http');

      // Login & logout in HTTPS staging set and clear Secure; HttpOnly; SameSite=Lax cookies
      await createAccount('admin', 'stageadmin@iso.test');
      const stageLogin = await request(stagingApp)
        .post('/api/v1/auth/admin/login')
        .set('Origin', 'https://admin-staging.example.com')
        .set('X-Forwarded-Proto', 'https')
        .send({ email: 'stageadmin@iso.test', password: 'StrongPassword123' });
      expect(stageLogin.status).toBe(200);
      expect(stageLogin.headers['set-cookie'][0]).toMatch(/Secure/i);
      expect(stageLogin.headers['set-cookie'][0]).toMatch(/HttpOnly/i);
      expect(stageLogin.headers['set-cookie'][0]).toMatch(/SameSite=Lax/i);
      expect(stageLogin.headers['set-cookie'][0]).toMatch(/Path=\/api\/v1\/auth\/admin/i);

      const stageLogout = await request(stagingApp)
        .post('/api/v1/auth/admin/logout')
        .set('Origin', 'https://admin-staging.example.com')
        .set('Cookie', getCookieHeader(stageLogin.headers['set-cookie'], 'adm_refresh_token'));
      expect(stageLogout.status).toBe(204);
      expect(stageLogout.headers['set-cookie'][0]).toMatch(/Secure/i);
      expect(stageLogout.headers['set-cookie'][0]).toMatch(/HttpOnly/i);
      expect(stageLogout.headers['set-cookie'][0]).toMatch(/SameSite=Lax/i);
      expect(stageLogout.headers['set-cookie'][0]).toMatch(/Path=\/api\/v1\/auth\/admin/i);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetEnvCache();
    }
  });
});

describe('DEPLOY-001 & FE-001 — Vercel SPA rewrites and security headers/CSP', () => {
  function parseCsp(cspHeader) {
    const map = {};
    for (const part of cspHeader.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const [dir, ...vals] = trimmed.split(/\s+/);
      map[dir] = vals;
    }
    return map;
  }

  it.each([
    ['storefront', 'apps/storefront/vercel.json', true],
    ['admin', 'apps/admin/vercel.json', false],
  ])('validates %s vercel.json rewrite exclusions and hardened CSP directives', (_name, relPath, allowsRazorpay) => {
    const raw = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
    const config = JSON.parse(raw);

    // 1. SPA rewrite validation
    expect(Array.isArray(config.rewrites)).toBe(true);
    expect(config.rewrites).toHaveLength(1);
    const rule = config.rewrites[0];
    expect(rule.destination).toBe('/index.html');

    // Convert Vercel source regex `/((?!...))` to JS RegExp anchored across full path
    const innerPattern = rule.source.slice(1);
    const re = new RegExp(`^/${innerPattern}$`);

    for (const spaRoute of [
      '/products',
      '/products/velvet-matte-lipstick',
      '/cart',
      '/checkout',
      '/orders',
      '/orders/ORD-20261231-00001',
      '/account',
      '/account/orders',
      '/inventory',
      '/catalog',
      '/settings',
      '/categories',
      '/brands',
      '/media',
    ]) {
      expect(re.test(spaRoute), `Expected rewrite to match ${spaRoute}`).toBe(true);
    }

    for (const excludedPath of [
      '/api',
      '/api/v1/orders',
      '/assets/index-abc123.js',
      '/assets/index-abc123.css',
      '/favicon.ico',
      '/robots.txt',
      '/missing-image.webp',
      '/bundle.js',
    ]) {
      expect(re.test(excludedPath), `Expected rewrite NOT to match ${excludedPath}`).toBe(false);
    }

    // 2. Security headers validation
    const headerList = config.headers?.[0]?.headers || [];
    const byKey = Object.fromEntries(headerList.map((h) => [h.key, h.value]));

    expect(byKey['X-Content-Type-Options']).toBe('nosniff');
    expect(byKey['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(byKey['X-Frame-Options']).toBe('DENY');
    expect(byKey['Strict-Transport-Security']).toMatch(/max-age=31536000;\s*includeSubDomains/);
    expect(byKey['Content-Security-Policy']).toBeTruthy();

    const csp = parseCsp(byKey['Content-Security-Policy']);
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['base-uri']).toEqual(["'self'"]);
    expect(csp['form-action']).toEqual(["'self'"]);
    expect(csp['upgrade-insecure-requests']).toBeDefined();

    // Never allow unsafe-eval anywhere or unsafe-inline in script-src
    expect(byKey['Content-Security-Policy']).not.toContain("'unsafe-eval'");
    expect(csp['script-src']).not.toContain("'unsafe-inline'");

    // Fonts & Cloudinary images allowed strictly
    expect(csp['style-src']).toContain('https://fonts.googleapis.com');
    expect(csp['font-src']).toContain('https://fonts.gstatic.com');
    expect(csp['img-src']).toContain('https://res.cloudinary.com');
    expect(csp['img-src']).not.toContain('https:');
    expect(csp['connect-src']).not.toContain('*');

    if (allowsRazorpay) {
      expect(csp['script-src']).toContain('https://checkout.razorpay.com');
      expect(csp['connect-src']).toContain('https://api.razorpay.com');
      expect(csp['frame-src']).toContain('https://api.razorpay.com');
      expect(csp['frame-src']).toContain('https://checkout.razorpay.com');
    } else {
      expect(csp['script-src']).toEqual(["'self'"]);
      expect(csp['style-src']).not.toContain("'unsafe-inline'");
      expect(csp['frame-src']).toEqual(["'none'"]);
      expect(byKey['X-Robots-Tag']).toBe('noindex, nofollow');
    }
  });
});
