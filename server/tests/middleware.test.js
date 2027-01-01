import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { AppError } from '../src/utils/AppError.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { notFound } from '../src/middleware/notFound.js';
import { startTestDB, stopTestDB } from './setup.js';

let app;

beforeAll(async () => {
  await startTestDB();
  app = createApp();
});

afterAll(async () => {
  await stopTestDB();
});

describe('Foundation, middleware & error handling', () => {
  it('returns 200 on /health and /ready with X-Request-Id header', async () => {
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.success).toBe(true);
    expect(health.body.data.status).toBe('ok');
    expect(health.headers['x-request-id']).toBeTruthy();

    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.data.database).toBe('connected');
  });

  it('returns structured 404 envelope for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.meta.requestId).toBeTruthy();
  });

  it('returns 400 on malformed JSON body', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": "broken');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('rejects MongoDB operator injection keys in request body', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({
      email: { $ne: '' },
      password: 'password123',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT_KEY');
  });

  it('rejects disallowed CORS origins', async () => {
    const res = await request(app)
      .get('/health')
      .set('Origin', 'https://evil.example.com');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CORS_ORIGIN_DENIED');
  });

  it('maps AppError, duplicate key, and unexpected errors consistently', async () => {
    const errApp = express();
    errApp.get('/op', (_req, _res, next) =>
      next(new AppError('CUSTOM_CONFLICT', 'Conflict happened', 409))
    );
    errApp.get('/dup', (_req, _res, next) => next({ code: 11000, keyPattern: { email: 1 } }));
    errApp.get('/boom', (_req, _res, next) => next(new Error('secret db string')));
    errApp.use(notFound);
    errApp.use(errorHandler);

    const op = await request(errApp).get('/op');
    expect(op.status).toBe(409);
    expect(op.body.error.code).toBe('CUSTOM_CONFLICT');

    const dup = await request(errApp).get('/dup');
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_RESOURCE');

    const prev = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const boomProd = await request(errApp).get('/boom');
      expect(boomProd.status).toBe(500);
      expect(boomProd.body.error.message).toBe('An unexpected error occurred');

      process.env.NODE_ENV = 'staging';
      const boomStaging = await request(errApp).get('/boom');
      expect(boomStaging.status).toBe(500);
      expect(boomStaging.body.error.message).toBe('An unexpected error occurred');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('fails fast on invalid environment configuration', () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        MONGODB_URI: '',
        JWT_ACCESS_SECRET: 'short',
        STOREFRONT_ORIGIN: 'not-a-url',
        ADMIN_ORIGIN: 'not-a-url',
      })
    ).toThrow(/Invalid environment configuration/i);
  });
});
