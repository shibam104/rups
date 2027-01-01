import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetEnvCache } from '../src/config/env.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import {
  apiRateLimiter,
  authRateLimiter,
  MongoRateLimitStore,
} from '../src/middleware/rateLimit.js';
import { RateLimitEntry } from '../src/middleware/rateLimitEntry.model.js';
import { clearTestDB, startTestDB, stopTestDB } from './setup.js';

function createScopedProbeApp({
  trustProxy = false,
  limiter,
  injectUser = null,
}) {
  const app = express();
  app.set('trust proxy', trustProxy);
  if (injectUser) {
    app.use((req, _res, next) => {
      req.user = injectUser(req);
      next();
    });
  }
  app.use('/probe', limiter, (_req, res) => {
    res.status(200).json({ success: true, data: { ok: true } });
  });
  app.use(errorHandler);
  return app;
}

describe('RATE-001 — Shared MongoDB rate limiting & scoped auth buckets', () => {
  const prevEnv = {};

  beforeAll(async () => {
    await startTestDB();
    Object.assign(prevEnv, {
      NODE_ENV: process.env.NODE_ENV,
      TRUST_PROXY: process.env.TRUST_PROXY,
      RATE_LIMIT_MAX: process.env.RATE_LIMIT_MAX,
      AUTH_RATE_LIMIT_MAX: process.env.AUTH_RATE_LIMIT_MAX,
      AUTH_LOGIN_RATE_LIMIT_MAX: process.env.AUTH_LOGIN_RATE_LIMIT_MAX,
      AUTH_REGISTER_RATE_LIMIT_MAX: process.env.AUTH_REGISTER_RATE_LIMIT_MAX,
      AUTH_REFRESH_RATE_LIMIT_MAX: process.env.AUTH_REFRESH_RATE_LIMIT_MAX,
      AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX: process.env.AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX,
      AUTH_LOGOUT_RATE_LIMIT_MAX: process.env.AUTH_LOGOUT_RATE_LIMIT_MAX,
    });
  });

  beforeEach(async () => {
    await clearTestDB();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCache();
  });

  afterAll(async () => {
    await stopTestDB();
  });

  it('shares rate-limit counts across multiple app instances and survives reinitialization without storing raw IPs', async () => {
    const appA = createScopedProbeApp({
      limiter: apiRateLimiter({
        prefix: 'rl:test:shared',
        getMax: () => 3,
        windowMs: 60_000,
        forceEnable: true,
      }),
    });
    const appB = createScopedProbeApp({
      limiter: apiRateLimiter({
        prefix: 'rl:test:shared',
        getMax: () => 3,
        windowMs: 60_000,
        forceEnable: true,
      }),
    });

    const r1 = await request(appA).get('/probe');
    const r2 = await request(appA).get('/probe');
    const r3 = await request(appB).get('/probe');
    const r4 = await request(appB).get('/probe');

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);
    expect(r4.status).toBe(429);
    expect(r4.body).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMIT_EXCEEDED' },
    });
    expect(r4.headers['ratelimit-limit']).toBe('3');
    expect(r4.headers['ratelimit-remaining']).toBe('0');
    expect(r4.headers['x-ratelimit-limit']).toBeUndefined();

    // Simulate process restart: brand-new app & store instance still enforce persisted count
    const appAfterRestart = createScopedProbeApp({
      limiter: apiRateLimiter({
        prefix: 'rl:test:shared',
        getMax: () => 3,
        windowMs: 60_000,
        forceEnable: true,
        store: new MongoRateLimitStore({ prefix: 'rl:test:shared', windowMs: 60_000 }),
      }),
    });
    const r5 = await request(appAfterRestart).get('/probe');
    expect(r5.status).toBe(429);

    // Ensure raw client IP is hashed in MongoDB rather than stored directly
    const entries = await RateLimitEntry.find({}).lean();
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toMatch(/^rl:test:shared:[0-9a-f]{32}$/);
    expect(entries[0].key).not.toContain('127.0.0.1');
    expect(entries[0].expiresAt).toBeInstanceOf(Date);
  });

  it('rolls over expired windows atomically even before MongoDB TTL deletes the document', async () => {
    let fakeNow = new Date('2027-01-01T00:00:00.000Z');
    const store = new MongoRateLimitStore({
      prefix: 'rl:test:rollover',
      windowMs: 10_000,
      nowFn: () => fakeNow,
    });
    const app = createScopedProbeApp({
      limiter: apiRateLimiter({
        prefix: 'rl:test:rollover',
        getMax: () => 2,
        windowMs: 10_000,
        forceEnable: true,
        store,
      }),
    });

    expect((await request(app).get('/probe')).status).toBe(200);
    expect((await request(app).get('/probe')).status).toBe(200);
    expect((await request(app).get('/probe')).status).toBe(429);

    // Advance clock past window expiry; document still exists in DB (TTL hasn't swept yet)
    fakeNow = new Date(fakeNow.getTime() + 10_001);
    expect(await RateLimitEntry.countDocuments({})).toBe(1);

    const afterExpiry = await request(app).get('/probe');
    expect(afterExpiry.status).toBe(200);
    const updated = await RateLimitEntry.findOne({}).lean();
    expect(updated.hits).toBe(1);
    expect(updated.resetAt.getTime()).toBe(fakeNow.getTime() + 10_000);
  });

  it('counts concurrent first-hit bursts atomically without duplicate-key failures', async () => {
    const app = createScopedProbeApp({
      limiter: apiRateLimiter({
        prefix: 'rl:test:burst',
        getMax: () => 5,
        windowMs: 60_000,
        forceEnable: true,
      }),
    });

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => request(app).get('/probe'))
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);

    const entry = await RateLimitEntry.findOne({}).lean();
    expect(entry.hits).toBe(10);
  });

  it('separates auth endpoint buckets and storefront/admin scopes so login cannot exhaust register, refresh, logout, or password change', async () => {
    process.env.NODE_ENV = 'staging';
    process.env.TRUST_PROXY = 'false';
    process.env.RATE_LIMIT_MAX = '100';
    process.env.AUTH_LOGIN_RATE_LIMIT_MAX = '2';
    process.env.AUTH_REGISTER_RATE_LIMIT_MAX = '2';
    process.env.AUTH_REFRESH_RATE_LIMIT_MAX = '3';
    process.env.AUTH_LOGOUT_RATE_LIMIT_MAX = '3';
    process.env.AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX = '2';
    resetEnvCache();

    const app = createApp();

    // Exhaust storefront login bucket (max 2)
    const login1 = await request(app)
      .post('/api/v1/auth/storefront/login')
      .send({ email: 'nobody@test.com', password: 'WrongPassword123' });
    const login2 = await request(app)
      .post('/api/v1/auth/storefront/login')
      .send({ email: 'nobody@test.com', password: 'WrongPassword123' });
    const login3 = await request(app)
      .post('/api/v1/auth/storefront/login')
      .send({ email: 'nobody@test.com', password: 'WrongPassword123' });

    expect(login1.status).toBe(401);
    expect(login2.status).toBe(401);
    expect(login3.status).toBe(429);
    expect(login3.body.error.code).toBe('AUTH_RATE_LIMIT_EXCEEDED');

    // Unrelated auth endpoints and admin login remain unblocked
    const reg = await request(app)
      .post('/api/v1/auth/storefront/register')
      .send({ name: 'Bad' });
    expect(reg.status).toBe(422);

    const refresh = await request(app)
      .post('/api/v1/auth/storefront/refresh')
      .set('X-Requested-With', 'fetch');
    expect(refresh.status).toBe(401);

    const logout = await request(app)
      .post('/api/v1/auth/storefront/logout')
      .set('X-Requested-With', 'fetch');
    expect(logout.status).toBe(204);

    const adminLogin = await request(app)
      .post('/api/v1/auth/admin/login')
      .send({ email: 'admin@test.com', password: 'WrongPassword123' });
    expect(adminLogin.status).toBe(401);

    // Health probes remain unaffected outside API limiter
    expect((await request(app).get('/health')).status).toBe(200);
  });

  it('scopes passwordChange rate limits per authenticated user + IP', async () => {
    const app = createScopedProbeApp({
      injectUser: (req) => ({ id: req.get('x-test-user-id') }),
      limiter: authRateLimiter('passwordChange', {
        scopeKey: 'storefront',
        getMax: () => 2,
        windowMs: 60_000,
        forceEnable: true,
      }),
    });

    expect((await request(app).get('/probe').set('x-test-user-id', 'user-a')).status).toBe(200);
    expect((await request(app).get('/probe').set('x-test-user-id', 'user-a')).status).toBe(200);
    expect((await request(app).get('/probe').set('x-test-user-id', 'user-a')).status).toBe(429);
    // Different user on the same IP is NOT locked out by user-a
    expect((await request(app).get('/probe').set('x-test-user-id', 'user-b')).status).toBe(200);
  });

  it('fails closed with 503 RATE_LIMIT_STORE_UNAVAILABLE when the shared MongoDB store errors or disconnects', async () => {
    const app = createScopedProbeApp({
      limiter: apiRateLimiter({
        prefix: 'rl:test:failclosed',
        getMax: () => 5,
        windowMs: 60_000,
        forceEnable: true,
      }),
    });

    vi.spyOn(RateLimitEntry, 'findOneAndUpdate').mockRejectedValueOnce(
      new Error('MongoNetworkError: connection reset')
    );
    const dbErrRes = await request(app).get('/probe');
    expect(dbErrRes.status).toBe(503);
    expect(dbErrRes.body.error.code).toBe('RATE_LIMIT_STORE_UNAVAILABLE');

    const readySpy = vi
      .spyOn(mongoose.connection, 'readyState', 'get')
      .mockReturnValue(0);
    const disconnectedRes = await request(app).get('/probe');
    readySpy.mockRestore();
    expect(disconnectedRes.status).toBe(503);
    expect(disconnectedRes.body.error.code).toBe('RATE_LIMIT_STORE_UNAVAILABLE');
  });

  it('respects TRUST_PROXY strictly so spoofed X-Forwarded-For headers cannot bypass limits', async () => {
    // 1. TRUST_PROXY=false ignores X-Forwarded-For and keys on socket IP
    const directApp = createScopedProbeApp({
      trustProxy: false,
      limiter: apiRateLimiter({
        prefix: 'rl:test:direct',
        getMax: () => 2,
        windowMs: 60_000,
        forceEnable: true,
        // Avoid noisy validation warning in this intentional spoof simulation test
        validate: { xForwardedForHeader: false },
      }),
    });
    expect((await request(directApp).get('/probe').set('X-Forwarded-For', '198.51.100.1')).status).toBe(200);
    expect((await request(directApp).get('/probe').set('X-Forwarded-For', '198.51.100.2')).status).toBe(200);
    expect((await request(directApp).get('/probe').set('X-Forwarded-For', '198.51.100.3')).status).toBe(429);

    // 2. TRUST_PROXY=1 (Render single proxy hop) uses rightmost hop and resists prepended spoofed IPs
    const proxiedApp = createScopedProbeApp({
      trustProxy: 1,
      limiter: apiRateLimiter({
        prefix: 'rl:test:proxied',
        getMax: () => 2,
        windowMs: 60_000,
        forceEnable: true,
      }),
    });
    expect(
      (await request(proxiedApp).get('/probe').set('X-Forwarded-For', '10.0.0.1, 203.0.113.10')).status
    ).toBe(200);
    expect(
      (await request(proxiedApp).get('/probe').set('X-Forwarded-For', '10.9.9.9, 203.0.113.10')).status
    ).toBe(200);
    expect(
      (await request(proxiedApp).get('/probe').set('X-Forwarded-For', '10.8.8.8, 203.0.113.10')).status
    ).toBe(429);
    // Distinct real client behind the same proxy gets its own bucket
    expect(
      (await request(proxiedApp).get('/probe').set('X-Forwarded-For', '10.0.0.1, 203.0.113.11')).status
    ).toBe(200);
  });
});
