import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Writable } from 'node:stream';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/config/logger.js';
import { User } from '../src/modules/users/user.model.js';
import { RefreshToken } from '../src/modules/auth/refreshToken.model.js';
import { updateCustomerStatus } from '../src/modules/users/user.service.js';
import {
  ADMIN_SEED_CONFIRM_VALUE,
  runSeedAdmin,
  validateSeedAdminEnv,
} from '../src/scripts/seedAdmin.js';
import { clearTestDB, getCookieHeader, startTestDB, stopTestDB } from './setup.js';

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

function createCapturingLogger() {
  const lines = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  const log = createLogger({ level: 'info' }, stream);
  return {
    log,
    parseAll: () =>
      lines
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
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

describe('SEC-002 — CSRF defense-in-depth for cookie-authenticated endpoints', () => {
  it('enforces exact Origin, Sec-Fetch-Site, and X-Requested-With: fetch on storefront and admin refresh/logout', async () => {
    await createAccount('customer', 'csrf-cust@test.com');
    await createAccount('admin', 'csrf-admin@test.com');

    const sfLogin = await request(app)
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'csrf-cust@test.com', password: 'StrongPassword123' });
    const sfCookie = getCookieHeader(sfLogin.headers['set-cookie'], 'sf_refresh_token');

    const admLogin = await request(app)
      .post('/api/v1/auth/admin/login')
      .set('Origin', 'http://localhost:5174')
      .send({ email: 'csrf-admin@test.com', password: 'StrongPassword123' });
    const admCookie = getCookieHeader(admLogin.headers['set-cookie'], 'adm_refresh_token');

    // 1. Missing Origin AND missing custom header -> 403 CSRF_CHECK_FAILED (no automatic bypass)
    for (const [url, cookie] of [
      ['/api/v1/auth/storefront/refresh', sfCookie],
      ['/api/v1/auth/storefront/logout', sfCookie],
      ['/api/v1/auth/admin/refresh', admCookie],
      ['/api/v1/auth/admin/logout', admCookie],
    ]) {
      const res = await request(app).post(url).set('Cookie', cookie);
      expect(res.status, `Expected 403 for ${url} without Origin or custom header`).toBe(403);
      expect(res.body.error.code).toBe('CSRF_CHECK_FAILED');
    }

    // 2. Wrong custom header value without Origin -> 403 CSRF_CHECK_FAILED
    const wrongHeader = await request(app)
      .post('/api/v1/auth/storefront/refresh')
      .set('Cookie', sfCookie)
      .set('X-Requested-With', 'XMLHttpRequest');
    expect(wrongHeader.status).toBe(403);
    expect(wrongHeader.body.error.code).toBe('CSRF_CHECK_FAILED');

    // 3. Disallowed Origin rejected even if X-Requested-With: fetch is supplied
    const evilOrigin = await request(app)
      .post('/api/v1/auth/storefront/refresh')
      .set('Origin', 'https://evil.example.com')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', sfCookie);
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.body.error.code).toBe('CORS_ORIGIN_DENIED');

    // 4. Cross-app Origin rejected even with X-Requested-With: fetch
    const crossSfToAdm = await request(app)
      .post('/api/v1/auth/admin/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', admCookie);
    expect(crossSfToAdm.status).toBe(403);
    expect(crossSfToAdm.body.error.code).toBe('CORS_ORIGIN_DENIED');

    const crossAdmToSf = await request(app)
      .post('/api/v1/auth/storefront/logout')
      .set('Origin', 'http://localhost:5174')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', sfCookie);
    expect(crossAdmToSf.status).toBe(403);
    expect(crossAdmToSf.body.error.code).toBe('CORS_ORIGIN_DENIED');

    // 5. Invalid Sec-Fetch-Site rejected even with allowed Origin or custom header
    for (const badSite of ['cross-site', 'none', 'evil']) {
      const badWithOrigin = await request(app)
        .post('/api/v1/auth/storefront/refresh')
        .set('Origin', 'http://localhost:5173')
        .set('Sec-Fetch-Site', badSite)
        .set('X-Requested-With', 'fetch')
        .set('Cookie', sfCookie);
      expect(badWithOrigin.status, `Expected 403 for Sec-Fetch-Site: ${badSite}`).toBe(403);
      expect(badWithOrigin.body.error.code).toBe('CSRF_CHECK_FAILED');

      const badNoOrigin = await request(app)
        .post('/api/v1/auth/admin/logout')
        .set('Sec-Fetch-Site', badSite)
        .set('X-Requested-With', 'fetch')
        .set('Cookie', admCookie);
      expect(badNoOrigin.status).toBe(403);
      expect(badNoOrigin.body.error.code).toBe('CSRF_CHECK_FAILED');
    }

    // 6. CORS preflight permits X-Requested-With for allowlisted origins and denies unknown origins
    const preflightOk = await request(app)
      .options('/api/v1/auth/storefront/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'X-Requested-With');
    expect(preflightOk.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(preflightOk.headers['access-control-allow-headers']).toMatch(/X-Requested-With/i);

    const preflightBad = await request(app)
      .options('/api/v1/auth/storefront/refresh')
      .set('Origin', 'https://evil.example.com')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'X-Requested-With');
    expect(preflightBad.status).toBe(403);

    // 7. Allowed storefront Origin + same-site Sec-Fetch-Site succeeds and rotates cookie
    const sfOk = await request(app)
      .post('/api/v1/auth/storefront/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Sec-Fetch-Site', 'same-site')
      .set('X-Requested-With', 'fetch')
      .set('Cookie', sfCookie);
    expect(sfOk.status).toBe(200);
    const sfCookie2 = getCookieHeader(sfOk.headers['set-cookie'], 'sf_refresh_token');
    expect(sfCookie2).not.toBe(sfCookie);

    // 8. Allowed admin Origin + same-origin Sec-Fetch-Site succeeds
    const admOk = await request(app)
      .post('/api/v1/auth/admin/refresh')
      .set('Origin', 'http://localhost:5174')
      .set('Sec-Fetch-Site', 'same-origin')
      .set('Cookie', admCookie);
    expect(admOk.status).toBe(200);
    const admCookie2 = getCookieHeader(admOk.headers['set-cookie'], 'adm_refresh_token');

    // 9. Missing Origin WITH X-Requested-With: fetch succeeds for non-browser clients (logout)
    expect(
      (
        await request(app)
          .post('/api/v1/auth/storefront/logout')
          .set('X-Requested-With', 'fetch')
          .set('Cookie', sfCookie2)
      ).status
    ).toBe(204);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/admin/logout')
          .set('X-Requested-With', 'fetch')
          .set('Cookie', admCookie2)
      ).status
    ).toBe(204);
  });
});

describe('LOG-001 — Pino sensitive-data redaction', () => {
  it('redacts top-level, nested, array, header, request-body, and error secret/PII fields while keeping diagnostics readable', () => {
    const { log, parseAll } = createCapturingLogger();

    const secretErr = new Error('Provider call failed');
    secretErr.razorpayKeySecret = 'ERR_RZP_SECRET_123';
    secretErr.guestAccessToken = 'ERR_GUEST_TOKEN_456';

    log.info(
      {
        requestId: 'req_diag_99',
        method: 'POST',
        path: '/api/v1/orders',
        statusCode: 201,
        durationMs: 14.5,
        orderId: '660000000000000000000001',
        orderNumber: 'ORD-2027-0001',
        userId: '660000000000000000000002',
        role: 'customer',
        password: 'pw-top',
        passwordHash: 'hash-top',
        passwordConfirmation: 'pw-confirm',
        currentPassword: 'pw-cur',
        newPassword: 'pw-new',
        token: 'tok-top',
        refreshToken: 'rt-top',
        accessToken: 'at-top',
        tokenHash: 'th-top',
        guestToken: 'gt-top',
        guestAccessToken: 'gat-top',
        guestAccessTokenHash: 'gath-top',
        razorpayKeySecret: 'rzp-top',
        razorpayWebhookSecret: 'rzp-wh-top',
        cloudinaryApiSecret: 'cld-top',
        emailApiKey: 're-top',
        EMAIL_API_KEY: 're-env-top',
        email: 'top@example.com',
        phone: '9876543210',
        credentials: { user: 'u', pass: 'p' },
        provider: {
          razorpayKeySecret: 'rzp-nested',
          razorpayWebhookSecret: 'rzp-wh-nested',
          cloudinaryApiSecret: 'cld-nested',
          emailApiKey: 're-nested',
        },
        order: {
          customerSnapshot: {
            email: 'snap@example.com',
            phone: '9111111111',
          },
        },
        items: [{ email: 'arr@example.com', guestAccessToken: 'arr-gat' }],
        req: {
          headers: {
            authorization: 'Bearer secret.jwt.here',
            cookie: 'sf_refresh_token=secretcookie',
            'x-guest-token': 'header-guest-token',
            'x-razorpay-signature': 'sig-secret',
          },
          body: {
            password: 'body-pw',
            guest: {
              email: 'guest@example.com',
              phone: '9222222222',
              name: 'Guest Secret Name',
            },
          },
        },
        res: {
          headers: {
            'set-cookie': 'adm_refresh_token=secretsetcookie',
          },
        },
      },
      'structured redaction check'
    );

    log.error({ err: secretErr, requestId: 'req_err_1' }, 'error redaction check');

    const [infoEntry, errEntry] = parseAll();
    const rawCombined = JSON.stringify([infoEntry, errEntry]);

    // Harmless diagnostic fields remain readable
    expect(infoEntry.requestId).toBe('req_diag_99');
    expect(infoEntry.method).toBe('POST');
    expect(infoEntry.path).toBe('/api/v1/orders');
    expect(infoEntry.statusCode).toBe(201);
    expect(infoEntry.durationMs).toBe(14.5);
    expect(infoEntry.orderId).toBe('660000000000000000000001');
    expect(infoEntry.orderNumber).toBe('ORD-2027-0001');
    expect(infoEntry.userId).toBe('660000000000000000000002');
    expect(infoEntry.role).toBe('customer');
    expect(errEntry.requestId).toBe('req_err_1');

    // No sensitive value appears anywhere in serialized log output
    for (const secret of [
      'pw-top',
      'hash-top',
      'pw-confirm',
      'pw-cur',
      'pw-new',
      'tok-top',
      'rt-top',
      'at-top',
      'th-top',
      'gt-top',
      'gat-top',
      'gath-top',
      'rzp-top',
      'rzp-wh-top',
      'cld-top',
      're-top',
      're-env-top',
      'top@example.com',
      '9876543210',
      'rzp-nested',
      'rzp-wh-nested',
      'cld-nested',
      're-nested',
      'snap@example.com',
      '9111111111',
      'arr@example.com',
      'arr-gat',
      'Bearer secret.jwt.here',
      'secretcookie',
      'header-guest-token',
      'sig-secret',
      'body-pw',
      'guest@example.com',
      '9222222222',
      'Guest Secret Name',
      'secretsetcookie',
      'ERR_RZP_SECRET_123',
      'ERR_GUEST_TOKEN_456',
    ]) {
      expect(rawCombined, `Secret leaked in logs: ${secret}`).not.toContain(secret);
    }

    expect(infoEntry.guestAccessToken).toBe('[REDACTED]');
    expect(infoEntry.provider.razorpayKeySecret).toBe('[REDACTED]');
    expect(infoEntry.order.customerSnapshot.email).toBe('[REDACTED]');
    expect(infoEntry.items[0].email).toBe('[REDACTED]');
    expect(infoEntry.req.headers['x-guest-token']).toBe('[REDACTED]');
    expect(infoEntry.req.body.guest.email).toBe('[REDACTED]');
    expect(infoEntry.credentials).toBe('[REDACTED]');
  });

  it('redacts generic credential aliases (apiKey/api_key/API_KEY, clientSecret/client_secret, authorization, cookie, set-cookie) across top-level, nested, body, header, and array paths', () => {
    const { log, parseAll } = createCapturingLogger();

    log.info(
      {
        requestId: 'req_generic_cred_1',
        orderNumber: 'ORD-2027-0042',
        statusCode: 200,
        apiKey: 'gen-api-key-camel',
        api_key: 'gen-api-key-snake',
        API_KEY: 'gen-api-key-upper',
        apiSecret: 'gen-api-secret-camel',
        api_secret: 'gen-api-secret-snake',
        clientSecret: 'gen-client-secret-top',
        client_secret: 'gen-client-secret-snake-top',
        authorization: 'Bearer gen-top-auth-jwt',
        cookie: 'sf_refresh_token=gen-top-cookie',
        'set-cookie': 'adm_refresh_token=gen-top-set-cookie',
        provider: {
          apiKey: 'prov-api-key',
          api_key: 'prov-api-key-snake',
          clientSecret: 'prov-client-secret',
          client_secret: 'prov-client-secret-snake',
          webhook_secret: 'prov-webhook-secret',
          'set-cookie': 'prov-set-cookie',
        },
        providers: [
          {
            apiKey: 'arr-api-key',
            clientSecret: 'arr-client-secret',
            authorization: 'Bearer arr-auth',
            cookie: 'arr-cookie',
            'set-cookie': 'arr-set-cookie',
          },
        ],
        req: {
          body: {
            apiKey: 'body-api-key',
            client_secret: 'body-client-secret',
          },
          headers: {
            authorization: 'Bearer req-hdr-auth',
            cookie: 'req-hdr-cookie',
          },
        },
        res: {
          headers: {
            'set-cookie': 'res-hdr-set-cookie',
          },
        },
      },
      'generic credential redaction check'
    );

    const [entry] = parseAll();
    const raw = JSON.stringify(entry);

    // Harmless diagnostics stay readable
    expect(entry.requestId).toBe('req_generic_cred_1');
    expect(entry.orderNumber).toBe('ORD-2027-0042');
    expect(entry.statusCode).toBe(200);

    // Every sensitive credential value must be absent
    for (const secret of [
      'gen-api-key-camel',
      'gen-api-key-snake',
      'gen-api-key-upper',
      'gen-api-secret-camel',
      'gen-api-secret-snake',
      'gen-client-secret-top',
      'gen-client-secret-snake-top',
      'gen-top-auth-jwt',
      'gen-top-cookie',
      'gen-top-set-cookie',
      'prov-api-key',
      'prov-api-key-snake',
      'prov-client-secret',
      'prov-client-secret-snake',
      'prov-webhook-secret',
      'prov-set-cookie',
      'arr-api-key',
      'arr-client-secret',
      'arr-auth',
      'arr-cookie',
      'arr-set-cookie',
      'body-api-key',
      'body-client-secret',
      'req-hdr-auth',
      'req-hdr-cookie',
      'res-hdr-set-cookie',
    ]) {
      expect(raw, `Credential leaked in logs: ${secret}`).not.toContain(secret);
    }

    // Explicit [REDACTED] assertions
    expect(entry.apiKey).toBe('[REDACTED]');
    expect(entry.api_key).toBe('[REDACTED]');
    expect(entry.API_KEY).toBe('[REDACTED]');
    expect(entry.apiSecret).toBe('[REDACTED]');
    expect(entry.api_secret).toBe('[REDACTED]');
    expect(entry.clientSecret).toBe('[REDACTED]');
    expect(entry.client_secret).toBe('[REDACTED]');
    expect(entry.authorization).toBe('[REDACTED]');
    expect(entry.cookie).toBe('[REDACTED]');
    expect(entry['set-cookie']).toBe('[REDACTED]');
    expect(entry.provider.apiKey).toBe('[REDACTED]');
    expect(entry.provider.clientSecret).toBe('[REDACTED]');
    expect(entry.provider.client_secret).toBe('[REDACTED]');
    expect(entry.provider.webhook_secret).toBe('[REDACTED]');
    expect(entry.provider['set-cookie']).toBe('[REDACTED]');
    expect(entry.providers[0].apiKey).toBe('[REDACTED]');
    expect(entry.providers[0].clientSecret).toBe('[REDACTED]');
    expect(entry.providers[0].authorization).toBe('[REDACTED]');
    expect(entry.providers[0].cookie).toBe('[REDACTED]');
    expect(entry.providers[0]['set-cookie']).toBe('[REDACTED]');
    expect(entry.req.body.apiKey).toBe('[REDACTED]');
    expect(entry.req.body.client_secret).toBe('[REDACTED]');
    expect(entry.req.headers.authorization).toBe('[REDACTED]');
    expect(entry.req.headers.cookie).toBe('[REDACTED]');
    expect(entry.res.headers['set-cookie']).toBe('[REDACTED]');
  });
});

describe('USER-001 — Atomic customer deactivation and refresh-token revocation', () => {
  it('deactivates customer and revokes all refresh-token families atomically, and reactivation does not restore revoked tokens', async () => {
    const customer = await createAccount('customer', 'deact@test.com');
    const admin = await createAccount('admin', 'admin-deact@test.com');

    const login1 = await request(app)
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'deact@test.com', password: 'StrongPassword123' });
    const login2 = await request(app)
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'deact@test.com', password: 'StrongPassword123' });
    const admLogin = await request(app)
      .post('/api/v1/auth/admin/login')
      .set('Origin', 'http://localhost:5174')
      .send({ email: 'admin-deact@test.com', password: 'StrongPassword123' });

    const cookie1 = getCookieHeader(login1.headers['set-cookie'], 'sf_refresh_token');
    const cookie2 = getCookieHeader(login2.headers['set-cookie'], 'sf_refresh_token');

    expect(await RefreshToken.countDocuments({ userId: customer._id, revokedAt: null })).toBe(2);

    const deact = await request(app)
      .patch(`/api/v1/admin/customers/${customer._id}/status`)
      .set('Authorization', `Bearer ${admLogin.body.data.accessToken}`)
      .send({ isActive: false });
    expect(deact.status).toBe(200);
    expect(deact.body.data.isActive).toBe(false);

    expect(await RefreshToken.countDocuments({ userId: customer._id, revokedAt: null })).toBe(0);
    expect(
      (
        await request(app)
          .get('/api/v1/auth/storefront/me')
          .set('Authorization', `Bearer ${login1.body.data.accessToken}`)
      ).status
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/storefront/refresh')
          .set('X-Requested-With', 'fetch')
          .set('Cookie', cookie1)
      ).status
    ).toBe(401);

    // Reactivate customer — previously revoked tokens must stay revoked
    const react = await request(app)
      .patch(`/api/v1/admin/customers/${customer._id}/status`)
      .set('Authorization', `Bearer ${admLogin.body.data.accessToken}`)
      .send({ isActive: true });
    expect(react.status).toBe(200);
    expect(react.body.data.isActive).toBe(true);

    expect(await RefreshToken.countDocuments({ userId: customer._id, revokedAt: null })).toBe(0);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/storefront/refresh')
          .set('X-Requested-With', 'fetch')
          .set('Cookie', cookie1)
      ).status
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/storefront/refresh')
          .set('X-Requested-With', 'fetch')
          .set('Cookie', cookie2)
      ).status
    ).toBe(401);

    // Fresh login succeeds after reactivation
    const freshLogin = await request(app)
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'deact@test.com', password: 'StrongPassword123' });
    expect(freshLogin.status).toBe(200);
  });

  it('rolls back user deactivation when token revocation fails, and keeps tokens active when user update fails', async () => {
    const customer = await createAccount('customer', 'rollback-user@test.com');
    const login = await request(app)
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'rollback-user@test.com', password: 'StrongPassword123' });
    const cookie = getCookieHeader(login.headers['set-cookie'], 'sf_refresh_token');

    // 1. Failure during token revocation rolls back isActive = false
    const revokeSpy = vi
      .spyOn(RefreshToken, 'updateMany')
      .mockRejectedValueOnce(new Error('Simulated revocation DB failure'));
    await expect(updateCustomerStatus(customer._id, false)).rejects.toThrow(
      /Simulated revocation DB failure/
    );
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    revokeSpy.mockRestore();

    expect((await User.findById(customer._id).lean()).isActive).toBe(true);
    expect(await RefreshToken.countDocuments({ userId: customer._id, revokedAt: null })).toBe(1);

    // 2. Failure during user update keeps tokens untouched
    const userSpy = vi
      .spyOn(User, 'findOneAndUpdate')
      .mockRejectedValueOnce(new Error('Simulated user update DB failure'));
    await expect(updateCustomerStatus(customer._id, false)).rejects.toThrow(
      /Simulated user update DB failure/
    );
    userSpy.mockRestore();

    expect((await User.findById(customer._id).lean()).isActive).toBe(true);
    expect(await RefreshToken.countDocuments({ userId: customer._id, revokedAt: null })).toBe(1);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/storefront/refresh')
          .set('X-Requested-With', 'fetch')
          .set('Cookie', cookie)
      ).status
    ).toBe(200);
  });

  it('prevents concurrent deactivation and refresh from leaving any active session for a deactivated user', async () => {
    const customer = await createAccount('customer', 'race-deact@test.com');
    const login = await request(app)
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'race-deact@test.com', password: 'StrongPassword123' });
    const cookie = getCookieHeader(login.headers['set-cookie'], 'sf_refresh_token');

    await Promise.all([
      updateCustomerStatus(customer._id, false),
      request(app)
        .post('/api/v1/auth/storefront/refresh')
        .set('X-Requested-With', 'fetch')
        .set('Cookie', cookie),
    ]);

    const finalUser = await User.findById(customer._id).lean();
    const activeTokens = await RefreshToken.countDocuments({
      userId: customer._id,
      revokedAt: null,
    });
    expect(finalUser.isActive).toBe(false);
    expect(activeTokens).toBe(0);
  });
});

describe('DOC-001 — Password reuse prevention & admin seed guardrails', () => {
  it('rejects reusing current password, rejects wrong current password, and revokes tokens on valid password change', async () => {
    const customer = await createAccount('customer', 'pwreuse@test.com', 'OriginalPass123');
    const login = await request(app)
      .post('/api/v1/auth/storefront/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'pwreuse@test.com', password: 'OriginalPass123' });
    const accessToken = login.body.data.accessToken;
    const cookie = getCookieHeader(login.headers['set-cookie'], 'sf_refresh_token');

    // Reuse rejected
    const reuseRes = await request(app)
      .post('/api/v1/auth/storefront/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'OriginalPass123', newPassword: 'OriginalPass123' });
    expect(reuseRes.status).toBe(400);
    expect(reuseRes.body.error.code).toBe('PASSWORD_REUSE_NOT_ALLOWED');
    expect(await RefreshToken.countDocuments({ userId: customer._id, revokedAt: null })).toBe(1);

    // Wrong current password rejected
    const wrongCur = await request(app)
      .post('/api/v1/auth/storefront/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'WrongPassword123', newPassword: 'BrandNewPass456' });
    expect(wrongCur.status).toBe(401);
    expect(wrongCur.body.error.code).toBe('INVALID_CREDENTIALS');

    // Different password succeeds and revokes refresh token
    const okRes = await request(app)
      .post('/api/v1/auth/storefront/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'OriginalPass123', newPassword: 'BrandNewPass456' });
    expect(okRes.status).toBe(200);
    expect(await RefreshToken.countDocuments({ userId: customer._id, revokedAt: null })).toBe(0);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/storefront/refresh')
          .set('X-Requested-With', 'fetch')
          .set('Cookie', cookie)
      ).status
    ).toBe(401);
  });

  it('enforces 12-char password minimum and explicit production confirmation in seedAdmin without overwriting existing admins or leaking secrets', async () => {
    const secretPw11 = 'Short12345!';
    const secretPw12 = 'StrongPass!12';

    expect(() =>
      validateSeedAdminEnv({ ADMIN_SEED_EMAIL: 'bad', ADMIN_SEED_PASSWORD: secretPw12 }, 'development')
    ).toThrow(/ADMIN_SEED_EMAIL/i);

    let err11 = null;
    try {
      validateSeedAdminEnv(
        { ADMIN_SEED_EMAIL: 'admin@seed.test', ADMIN_SEED_PASSWORD: secretPw11 },
        'development'
      );
    } catch (err) {
      err11 = err;
    }
    expect(err11?.message).toMatch(/12/);
    expect(err11?.message).not.toContain(secretPw11);

    let prodErr = null;
    try {
      validateSeedAdminEnv(
        {
          ADMIN_SEED_EMAIL: 'admin@seed.test',
          ADMIN_SEED_PASSWORD: secretPw12,
        },
        'production'
      );
    } catch (err) {
      prodErr = err;
    }
    expect(prodErr?.message).toMatch(new RegExp(ADMIN_SEED_CONFIRM_VALUE));
    expect(prodErr?.message).not.toContain(secretPw12);

    const validatedProd = validateSeedAdminEnv(
      {
        ADMIN_SEED_NAME: 'Owner',
        ADMIN_SEED_EMAIL: 'owner@seed.test',
        ADMIN_SEED_PASSWORD: secretPw12,
        ADMIN_SEED_CONFIRM: ADMIN_SEED_CONFIRM_VALUE,
      },
      'production'
    );
    expect(validatedProd.email).toBe('owner@seed.test');

    // runSeedAdmin creates once and skips idempotently without overwriting password
    const { log, parseAll } = createCapturingLogger();
    const first = await runSeedAdmin({
      source: {
        ADMIN_SEED_NAME: 'Owner',
        ADMIN_SEED_EMAIL: 'owner@seed.test',
        ADMIN_SEED_PASSWORD: secretPw12,
      },
      env: { NODE_ENV: 'development', BCRYPT_ROUNDS: 4 },
      log,
    });
    expect(first).toEqual({ created: true });

    const createdUser = await User.findOne({ email: 'owner@seed.test' }).select('+passwordHash');
    expect(createdUser.role).toBe('admin');
    expect(await bcrypt.compare(secretPw12, createdUser.passwordHash)).toBe(true);

    const second = await runSeedAdmin({
      source: {
        ADMIN_SEED_NAME: 'Overwrite Attempt',
        ADMIN_SEED_EMAIL: 'owner@seed.test',
        ADMIN_SEED_PASSWORD: 'AnotherStrongPassword99!',
      },
      env: { NODE_ENV: 'development', BCRYPT_ROUNDS: 4 },
      log,
    });
    expect(second).toEqual({ created: false, reason: 'already_exists' });

    const unchanged = await User.findOne({ email: 'owner@seed.test' }).select('+passwordHash');
    expect(unchanged.name).toBe('Owner');
    expect(await bcrypt.compare(secretPw12, unchanged.passwordHash)).toBe(true);

    const logDump = JSON.stringify(parseAll());
    expect(logDump).not.toContain(secretPw12);
    expect(logDump).not.toContain('AnotherStrongPassword99!');
  });
});
