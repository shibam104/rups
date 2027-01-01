import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/users/user.model.js';
import { RefreshToken } from '../src/modules/auth/refreshToken.model.js';
import { getEnv } from '../src/config/env.js';
import {
  clearTestDB,
  extractCookieValue,
  getCookieHeader,
  startTestDB,
  stopTestDB,
} from './setup.js';

let app;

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

describe('Authentication module', () => {
  it('validates registration payload and rejects invalid inputs', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'A',
      email: 'not-an-email',
      password: '123',
      role: 'admin', // disallowed extra field
    });

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(res.body.error.details)).toBe(true);
  });

  it('registers a customer, hashes password, sets httpOnly refresh cookie, and hides sensitive fields', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Priya Sharma',
      email: 'PRIYA@Example.com',
      phone: '9876543210',
      password: 'StrongPassword123',
    });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.user.email).toBe('priya@example.com');
    expect(res.body.data.user.role).toBe('customer');
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.refreshToken).toBeUndefined();

    const setCookie = res.headers['set-cookie'];
    expect(setCookie).toBeDefined();
    expect(setCookie[0]).toMatch(/HttpOnly/i);
    expect(setCookie[0]).toMatch(/Path=\/api\/v1\/auth/i);

    const dbUser = await User.findOne({ email: 'priya@example.com' }).select('+passwordHash');
    expect(dbUser.passwordHash).not.toBe('StrongPassword123');
    expect(await bcrypt.compare('StrongPassword123', dbUser.passwordHash)).toBe(true);

    const rawRefresh = extractCookieValue(setCookie);
    const dbToken = await RefreshToken.findOne({ userId: dbUser._id });
    expect(dbToken).toBeTruthy();
    expect(dbToken.tokenHash).not.toBe(rawRefresh);
  });

  it('rejects duplicate email registration with 409', async () => {
    const payload = {
      name: 'Priya Sharma',
      email: 'dup@example.com',
      password: 'StrongPassword123',
    };
    const first = await request(app).post('/api/v1/auth/register').send(payload);
    expect(first.status).toBe(201);

    const second = await request(app).post('/api/v1/auth/register').send(payload);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
  });

  it('logs in with valid credentials and rejects wrong password or unknown email', async () => {
    await request(app).post('/api/v1/auth/register').send({
      name: 'Test User',
      email: 'login@example.com',
      password: 'CorrectPassword123',
    });

    const ok = await request(app).post('/api/v1/auth/login').send({
      email: 'login@example.com',
      password: 'CorrectPassword123',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.accessToken).toBeTruthy();

    const wrongPass = await request(app).post('/api/v1/auth/login').send({
      email: 'login@example.com',
      password: 'WrongPassword123',
    });
    expect(wrongPass.status).toBe(401);
    expect(wrongPass.body.error.code).toBe('INVALID_CREDENTIALS');

    const unknown = await request(app).post('/api/v1/auth/login').send({
      email: 'missing@example.com',
      password: 'CorrectPassword123',
    });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('validates access token and rejects missing, invalid, or expired tokens', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Token User',
      email: 'token@example.com',
      password: 'StrongPassword123',
    });
    const accessToken = reg.body.data.accessToken;

    const ok = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.email).toBe('token@example.com');

    const missing = await request(app).get('/api/v1/auth/me');
    expect(missing.status).toBe(401);

    const invalid = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer malformed.jwt.token');
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe('INVALID_TOKEN');

    const env = getEnv();
    const expired = jwt.sign(
      { sub: reg.body.data.user.id, role: 'customer', type: 'access' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '-10s' }
    );
    const expRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${expired}`);
    expect(expRes.status).toBe(401);
    expect(expRes.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('rotates refresh tokens and detects reuse attacks by revoking the token family', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Rotate User',
      email: 'rotate@example.com',
      password: 'StrongPassword123',
    });
    const cookie1 = getCookieHeader(reg.headers['set-cookie']);

    // Rotate 1 -> 2
    const refresh1 = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie1);
    expect(refresh1.status).toBe(200);
    expect(refresh1.body.data.accessToken).toBeTruthy();

    const cookie2 = getCookieHeader(refresh1.headers['set-cookie']);
    expect(cookie2).not.toBe(cookie1);

    // Replay old token 1 -> reuse detection MUST revoke family (including token 2)
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie1);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    // Token 2 must now also be revoked
    const afterRevoke = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie2);
    expect(afterRevoke.status).toBe(401);
  });

  it('revokes session on logout and prevents subsequent refresh', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Logout User',
      email: 'logout@example.com',
      password: 'StrongPassword123',
    });
    const cookie = getCookieHeader(reg.headers['set-cookie']);

    const out = await request(app)
      .post('/api/v1/auth/logout')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie);
    expect(out.status).toBe(204);

    const afterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie);
    expect(afterLogout.status).toBe(401);
  });

  it('revokes all refresh tokens after password change', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Change Pass User',
      email: 'changepass@example.com',
      password: 'OldPassword123',
    });
    const cookie = getCookieHeader(reg.headers['set-cookie']);
    const accessToken = reg.body.data.accessToken;

    const change = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        currentPassword: 'OldPassword123',
        newPassword: 'NewPassword456',
      });
    expect(change.status).toBe(200);

    const afterChange = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie);
    expect(afterChange.status).toBe(401);

    const loginNew = await request(app).post('/api/v1/auth/login').send({
      email: 'changepass@example.com',
      password: 'NewPassword456',
    });
    expect(loginNew.status).toBe(200);
  });
});

describe('Phase 1.1 transactional safety', () => {
  function sha256(value) {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  it('atomically revokes previous token, creates one replacement in same family, and links replacedByHash', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Atomic Rotate User',
      email: 'atomicrotate@example.com',
      password: 'StrongPassword123',
    });

    const raw1 = extractCookieValue(reg.headers['set-cookie']);
    const hash1 = sha256(raw1);
    const cookie1 = getCookieHeader(reg.headers['set-cookie']);

    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie1);
    expect(res.status).toBe(200);

    const raw2 = extractCookieValue(res.headers['set-cookie']);
    const hash2 = sha256(raw2);

    const tokens = await RefreshToken.find({ userId: reg.body.data.user.id }).sort({ createdAt: 1 });
    expect(tokens).toHaveLength(2);

    const [oldToken, newToken] = tokens;
    expect(oldToken.tokenHash).toBe(hash1);
    expect(oldToken.revokedAt).not.toBeNull();
    expect(oldToken.replacedByHash).toBe(hash2);

    expect(newToken.tokenHash).toBe(hash2);
    expect(newToken.revokedAt).toBeNull();
    expect(newToken.replacedByHash).toBeNull();
    expect(newToken.familyId).toBe(oldToken.familyId);
  });

  it('aborts refresh rotation on mid-transaction failure leaving original token usable with no replacement', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Rollback Rotate User',
      email: 'rollbackrotate@example.com',
      password: 'StrongPassword123',
    });

    const raw1 = extractCookieValue(reg.headers['set-cookie']);
    const cookie1 = getCookieHeader(reg.headers['set-cookie']);

    // Simulate failure when updating previous token's replacedByHash
    const spy = vi
      .spyOn(RefreshToken, 'updateOne')
      .mockRejectedValueOnce(new Error('Simulated DB failure during replacedByHash link'));

    const failed = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie1);
    expect(failed.status).toBe(500);
    expect(spy).toHaveBeenCalledTimes(1);

    // Verify full rollback: still exactly 1 unrevoked token, replacedByHash is null
    const tokensAfterFail = await RefreshToken.find({ userId: reg.body.data.user.id });
    expect(tokensAfterFail).toHaveLength(1);
    expect(tokensAfterFail[0].tokenHash).toBe(sha256(raw1));
    expect(tokensAfterFail[0].revokedAt).toBeNull();
    expect(tokensAfterFail[0].replacedByHash).toBeNull();

    // Original token remains usable once DB recovers
    const retry = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie1);
    expect(retry.status).toBe(200);
    expect(retry.body.data.accessToken).toBeTruthy();
  });

  it('prevents concurrent refresh requests from issuing two valid descendants', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Race Rotate User',
      email: 'racerotate@example.com',
      password: 'StrongPassword123',
    });

    const cookie1 = getCookieHeader(reg.headers['set-cookie']);

    const [resA, resB] = await Promise.all([
      request(app).post('/api/v1/auth/refresh').set('X-Requested-With', 'fetch').set('Cookie', cookie1),
      request(app).post('/api/v1/auth/refresh').set('X-Requested-With', 'fetch').set('Cookie', cookie1),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);

    const failed = resA.status === 401 ? resA : resB;
    expect(failed.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    // Only one descendant was ever created, and reuse detection revoked the family
    const tokens = await RefreshToken.find({ userId: reg.body.data.user.id });
    expect(tokens).toHaveLength(2);
    const activeTokens = tokens.filter((t) => t.revokedAt === null);
    expect(activeTokens).toHaveLength(0);
  });

  it('atomically updates password and revokes every active refresh-token family', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Multi Device User',
      email: 'multidevice@example.com',
      password: 'OldPassword123',
    });
    const login2 = await request(app).post('/api/v1/auth/login').send({
      email: 'multidevice@example.com',
      password: 'OldPassword123',
    });

    const cookieFamily1 = getCookieHeader(reg.headers['set-cookie']);
    const cookieFamily2 = getCookieHeader(login2.headers['set-cookie']);
    const accessToken = reg.body.data.accessToken;

    const beforeTokens = await RefreshToken.find({
      userId: reg.body.data.user.id,
      revokedAt: null,
    });
    expect(beforeTokens).toHaveLength(2);
    expect(beforeTokens[0].familyId).not.toBe(beforeTokens[1].familyId);

    const change = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'OldPassword123', newPassword: 'NewPassword456' });
    expect(change.status).toBe(200);

    // Every family must be revoked
    const activeAfter = await RefreshToken.find({
      userId: reg.body.data.user.id,
      revokedAt: null,
    });
    expect(activeAfter).toHaveLength(0);

    expect((await request(app).post('/api/v1/auth/refresh').set('X-Requested-With', 'fetch').set('Cookie', cookieFamily1)).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/refresh').set('X-Requested-With', 'fetch').set('Cookie', cookieFamily2)).status).toBe(401);

    // Old password rejected, new password accepted
    expect(
      (
        await request(app).post('/api/v1/auth/login').send({
          email: 'multidevice@example.com',
          password: 'OldPassword123',
        })
      ).status
    ).toBe(401);
    expect(
      (
        await request(app).post('/api/v1/auth/login').send({
          email: 'multidevice@example.com',
          password: 'NewPassword456',
        })
      ).status
    ).toBe(200);
  });

  it('aborts password change on mid-transaction failure leaving original password and tokens unchanged', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Rollback Pass User',
      email: 'rollbackpass@example.com',
      password: 'OldPassword123',
    });

    const cookie = getCookieHeader(reg.headers['set-cookie']);
    const accessToken = reg.body.data.accessToken;

    const spy = vi
      .spyOn(RefreshToken, 'updateMany')
      .mockRejectedValueOnce(new Error('Simulated DB failure during token revocation'));

    const failed = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'OldPassword123', newPassword: 'NewPassword456' });
    expect(failed.status).toBe(500);
    expect(spy).toHaveBeenCalledTimes(1);

    // Original password still valid, new password invalid
    expect(
      (
        await request(app).post('/api/v1/auth/login').send({
          email: 'rollbackpass@example.com',
          password: 'OldPassword123',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request(app).post('/api/v1/auth/login').send({
          email: 'rollbackpass@example.com',
          password: 'NewPassword456',
        })
      ).status
    ).toBe(401);

    // Original refresh token remains active and usable
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', cookie);
    expect(refreshRes.status).toBe(200);
  });
});
