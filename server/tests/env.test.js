import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';

const BASE_PROD_ENV = Object.freeze({
  NODE_ENV: 'production',
  PORT: '10000',
  LOG_LEVEL: 'info',
  MONGODB_URI: 'mongodb+srv://app_user:SuperSecretDbPass!@cluster0.example.mongodb.net/cosmetics?retryWrites=true&w=majority',
  JWT_ACCESS_SECRET: 'prod-jwt-secret-distinct-value-with-over-32-characters-aaa',
  GUEST_TOKEN_SECRET: 'prod-guest-hmac-secret-distinct-value-over-32-characters-bbb',
  JWT_ACCESS_EXPIRES_IN: '15m',
  REFRESH_TOKEN_TTL_DAYS: '7',
  REFRESH_COOKIE_NAME: 'refresh_token',
  STOREFRONT_REFRESH_COOKIE_NAME: 'sf_refresh_token',
  ADMIN_REFRESH_COOKIE_NAME: 'adm_refresh_token',
  TRUST_PROXY: '1',
  COOKIE_SECURE: 'true',
  BCRYPT_ROUNDS: '12',
  STOREFRONT_ORIGIN: 'https://shop.example-cosmetics.com',
  ADMIN_ORIGIN: 'https://admin.example-cosmetics.com',
  ONLINE_RESERVATION_TTL_MINUTES: '15',
  PICKUP_RESERVATION_TTL_HOURS: '24',
  MAX_ACTIVE_GUEST_PICKUP_ORDERS: '2',
  MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS: '2',
  CLOUDINARY_CLOUD_NAME: 'prod-cloud',
  CLOUDINARY_API_KEY: '123456789',
  CLOUDINARY_API_SECRET: 'SuperSecretCloudinaryValue',
  RAZORPAY_KEY_ID: 'rzp_live_ABC123456789',
  RAZORPAY_KEY_SECRET: 'SuperSecretRazorpayKey',
  RAZORPAY_WEBHOOK_SECRET: 'SuperSecretWebhookKey',
  RAZORPAY_TIMEOUT_MS: '10000',
  EMAIL_ENABLED: 'true',
  EMAIL_PROVIDER: 'resend',
  EMAIL_API_KEY: 're_live_SuperSecretEmailKey123',
  EMAIL_FROM_ADDRESS: 'orders@example-cosmetics.com',
  EMAIL_FROM_NAME: 'Atelier Cosmetics',
});

describe('DEPLOY-002 — Production environment validation', () => {
  it('accepts a valid production configuration with Atlas SRV URI and live credentials', () => {
    const env = loadEnv({ ...BASE_PROD_ENV });
    expect(env.isProduction).toBe(true);
    expect(env.BCRYPT_ROUNDS).toBe(12);
    expect(env.EMAIL_ENABLED).toBe(true);
    expect(env.MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS).toBe(2);
    expect(env.RAZORPAY_TIMEOUT_MS).toBe(10_000);
  });

  it('accepts minimum and maximum bounded RAZORPAY_TIMEOUT_MS in production and defaults in non-production', () => {
    const minEnv = loadEnv({ ...BASE_PROD_ENV, RAZORPAY_TIMEOUT_MS: '1000' });
    const maxEnv = loadEnv({ ...BASE_PROD_ENV, RAZORPAY_TIMEOUT_MS: '15000' });
    expect(minEnv.RAZORPAY_TIMEOUT_MS).toBe(1000);
    expect(maxEnv.RAZORPAY_TIMEOUT_MS).toBe(15000);

    const devDefaultEnv = loadEnv({
      ...BASE_PROD_ENV,
      NODE_ENV: 'development',
      TRUST_PROXY: undefined,
      COOKIE_SECURE: undefined,
      MONGODB_URI: 'mongodb://127.0.0.1:27017/cosmetics_store?replicaSet=rs0',
      STOREFRONT_ORIGIN: 'http://localhost:5173',
      ADMIN_ORIGIN: 'http://localhost:5174',
      RAZORPAY_KEY_ID: 'rzp_test_dev123',
      RAZORPAY_TIMEOUT_MS: undefined,
      BCRYPT_ROUNDS: '4',
      EMAIL_ENABLED: 'false',
      EMAIL_API_KEY: '',
      EMAIL_FROM_ADDRESS: '',
    });
    expect(devDefaultEnv.RAZORPAY_TIMEOUT_MS).toBe(10_000);
    expect(devDefaultEnv.AUTH_LOGIN_RATE_LIMIT_MAX).toBe(15);
    expect(devDefaultEnv.AUTH_REGISTER_RATE_LIMIT_MAX).toBe(10);
    expect(devDefaultEnv.AUTH_REFRESH_RATE_LIMIT_MAX).toBe(30);
    expect(devDefaultEnv.AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX).toBe(5);
    expect(devDefaultEnv.AUTH_LOGOUT_RATE_LIMIT_MAX).toBe(30);
    expect(devDefaultEnv.MEDIA_RECOVERY_STALE_MS).toBe(300_000);
    expect(devDefaultEnv.MEDIA_RECOVERY_MAX_ATTEMPTS).toBe(5);
    expect(devDefaultEnv.RECONCILIATION_LEASE_MS).toBe(120_000);

    const fallbackLoginEnv = loadEnv({
      ...BASE_PROD_ENV,
      AUTH_RATE_LIMIT_MAX: '7',
      AUTH_LOGIN_RATE_LIMIT_MAX: undefined,
    });
    expect(fallbackLoginEnv.AUTH_LOGIN_RATE_LIMIT_MAX).toBe(7);

    const explicitLoginEnv = loadEnv({
      ...BASE_PROD_ENV,
      AUTH_RATE_LIMIT_MAX: '15',
      AUTH_LOGIN_RATE_LIMIT_MAX: '6',
    });
    expect(explicitLoginEnv.AUTH_LOGIN_RATE_LIMIT_MAX).toBe(6);
  });

  it('accepts multi-host non-loopback replica set URI and BCRYPT_ROUNDS=10 in production', () => {
    const env = loadEnv({
      ...BASE_PROD_ENV,
      TRUST_PROXY: '2',
      BCRYPT_ROUNDS: '10',
      MONGODB_URI:
        'mongodb://user:pass@mongo1.internal:27017,mongo2.internal:27017/cosmetics?replicaSet=rs0',
    });
    expect(env.BCRYPT_ROUNDS).toBe(10);
    expect(env.trustProxy).toBe(2);
    expect(env.cookieSecure).toBe(true);
    expect(env.suppressErrorDetails).toBe(true);
  });

  it('keeps staging distinct from production while defaulting Secure cookies for HTTPS staging', () => {
    const httpsStaging = loadEnv({
      ...BASE_PROD_ENV,
      NODE_ENV: 'staging',
      TRUST_PROXY: '1',
      COOKIE_SECURE: undefined,
      RAZORPAY_KEY_ID: 'rzp_test_staging123',
      EMAIL_ENABLED: 'false',
      EMAIL_API_KEY: '',
      EMAIL_FROM_ADDRESS: '',
    });
    expect(httpsStaging.NODE_ENV).toBe('staging');
    expect(httpsStaging.isProduction).toBe(false);
    expect(httpsStaging.isStaging).toBe(true);
    expect(httpsStaging.trustProxy).toBe(1);
    expect(httpsStaging.cookieSecure).toBe(true);
    expect(httpsStaging.suppressErrorDetails).toBe(true);
    expect(httpsStaging.cloudinaryEnvPrefix).toBe('staging');
    expect(httpsStaging.EMAIL_ENABLED).toBe(false);

    const httpStagingOverride = loadEnv({
      ...BASE_PROD_ENV,
      NODE_ENV: 'staging',
      TRUST_PROXY: undefined,
      COOKIE_SECURE: 'false',
      STOREFRONT_ORIGIN: 'http://localhost:5173',
      ADMIN_ORIGIN: 'http://localhost:5174',
      RAZORPAY_KEY_ID: 'rzp_test_staging123',
      EMAIL_ENABLED: 'false',
      EMAIL_API_KEY: '',
      EMAIL_FROM_ADDRESS: '',
    });
    expect(httpStagingOverride.trustProxy).toBe(false);
    expect(httpStagingOverride.cookieSecure).toBe(false);
  });

  it('keeps development flexible for localhost, test keys, and disabled email', () => {
    const env = loadEnv({
      ...BASE_PROD_ENV,
      NODE_ENV: 'development',
      TRUST_PROXY: undefined,
      COOKIE_SECURE: undefined,
      MONGODB_URI: 'mongodb://127.0.0.1:27017/cosmetics_store?replicaSet=rs0',
      STOREFRONT_ORIGIN: 'http://localhost:5173',
      ADMIN_ORIGIN: 'http://localhost:5174',
      RAZORPAY_KEY_ID: 'rzp_test_dev123',
      BCRYPT_ROUNDS: '4',
      EMAIL_ENABLED: 'false',
      EMAIL_API_KEY: '',
      EMAIL_FROM_ADDRESS: '',
    });
    expect(env.NODE_ENV).toBe('development');
    expect(env.trustProxy).toBe(false);
    expect(env.cookieSecure).toBe(false);
    expect(env.suppressErrorDetails).toBe(false);
  });

  it.each([
    ['missing TRUST_PROXY', { TRUST_PROXY: undefined }, /TRUST_PROXY must be explicitly configured/i],
    ['wildcard TRUST_PROXY=true', { TRUST_PROXY: 'true' }, /TRUST_PROXY/i],
    ['COOKIE_SECURE=false', { COOKIE_SECURE: 'false' }, /COOKIE_SECURE cannot be false/i],
    ['identical storefront and admin origins', { ADMIN_ORIGIN: 'https://shop.example-cosmetics.com' }, /must be distinct exact origins/i],
    ['colliding storefront and admin cookie names', { ADMIN_REFRESH_COOKIE_NAME: 'sf_refresh_token' }, /must all be distinct/i],
    ['invalid cookie name characters', { STOREFRONT_REFRESH_COOKIE_NAME: 'bad;cookie' }, /invalid cookie characters/i],
    ['non-HTTPS storefront origin', { STOREFRONT_ORIGIN: 'http://shop.example-cosmetics.com' }, /STOREFRONT_ORIGIN.*HTTPS/i],
    ['non-HTTPS admin origin', { ADMIN_ORIGIN: 'http://admin.example-cosmetics.com' }, /ADMIN_ORIGIN.*HTTPS/i],
    ['localhost storefront origin', { STOREFRONT_ORIGIN: 'https://localhost:5173' }, /STOREFRONT_ORIGIN.*localhost/i],
    ['loopback admin origin', { ADMIN_ORIGIN: 'https://127.0.0.1:5174' }, /ADMIN_ORIGIN.*loopback/i],
    ['127.0.0.1 MongoDB URI', { MONGODB_URI: 'mongodb://app:SuperSecretDbPass!@127.0.0.1:27017/cosmetics?replicaSet=rs0' }, /MONGODB_URI.*loopback/i],
    ['localhost MongoDB URI', { MONGODB_URI: 'mongodb://localhost:27017/cosmetics?replicaSet=rs0' }, /MONGODB_URI.*localhost/i],
    ['IPv6 loopback MongoDB URI', { MONGODB_URI: 'mongodb://[::1]:27017/cosmetics?replicaSet=rs0' }, /MONGODB_URI.*loopback/i],
    ['mixed remote + loopback MongoDB URI', { MONGODB_URI: 'mongodb://mongo1.example.com:27017,localhost:27017/cosmetics?replicaSet=rs0' }, /MONGODB_URI.*loopback/i],
    ['non-MongoDB URI scheme', { MONGODB_URI: 'https://mongo.example.com/cosmetics' }, /MONGODB_URI.*mongodb/i],
    ['Razorpay test-mode key', { RAZORPAY_KEY_ID: 'rzp_test_SecretTestKey' }, /RAZORPAY_KEY_ID.*rzp_live_/i],
    ['Razorpay placeholder key', { RAZORPAY_KEY_ID: 'replace-with-key' }, /RAZORPAY_KEY_ID.*rzp_live_/i],
    ['missing RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: undefined }, /RAZORPAY_TIMEOUT_MS must be explicitly configured/i],
    ['blank RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: '   ' }, /RAZORPAY_TIMEOUT_MS/i],
    ['zero RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: '0' }, /RAZORPAY_TIMEOUT_MS/i],
    ['negative RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: '-1000' }, /RAZORPAY_TIMEOUT_MS/i],
    ['too-short RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: '999' }, /RAZORPAY_TIMEOUT_MS/i],
    ['above-max RAZORPAY_TIMEOUT_MS (15001)', { RAZORPAY_TIMEOUT_MS: '15001' }, /RAZORPAY_TIMEOUT_MS/i],
    ['lease-length RAZORPAY_TIMEOUT_MS (30000)', { RAZORPAY_TIMEOUT_MS: '30000' }, /RAZORPAY_TIMEOUT_MS/i],
    ['fractional RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: '5000.5' }, /RAZORPAY_TIMEOUT_MS/i],
    ['non-numeric RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: 'unlimited' }, /RAZORPAY_TIMEOUT_MS/i],
    ['scientific-notation RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: '1e4' }, /RAZORPAY_TIMEOUT_MS/i],
    ['Infinity RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: Infinity }, /RAZORPAY_TIMEOUT_MS/i],
    ['NaN RAZORPAY_TIMEOUT_MS', { RAZORPAY_TIMEOUT_MS: NaN }, /RAZORPAY_TIMEOUT_MS/i],
    ['zero AUTH_LOGIN_RATE_LIMIT_MAX', { AUTH_LOGIN_RATE_LIMIT_MAX: '0' }, /AUTH_LOGIN_RATE_LIMIT_MAX/i],
    ['zero AUTH_REGISTER_RATE_LIMIT_MAX', { AUTH_REGISTER_RATE_LIMIT_MAX: '0' }, /AUTH_REGISTER_RATE_LIMIT_MAX/i],
    ['zero AUTH_REFRESH_RATE_LIMIT_MAX', { AUTH_REFRESH_RATE_LIMIT_MAX: '0' }, /AUTH_REFRESH_RATE_LIMIT_MAX/i],
    ['zero AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX', { AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX: '0' }, /AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX/i],
    ['zero AUTH_LOGOUT_RATE_LIMIT_MAX', { AUTH_LOGOUT_RATE_LIMIT_MAX: '0' }, /AUTH_LOGOUT_RATE_LIMIT_MAX/i],
    ['too-short MEDIA_RECOVERY_STALE_MS', { MEDIA_RECOVERY_STALE_MS: '1000' }, /MEDIA_RECOVERY_STALE_MS/i],
    ['too-large MEDIA_RECOVERY_STALE_MS', { MEDIA_RECOVERY_STALE_MS: '90000000' }, /MEDIA_RECOVERY_STALE_MS/i],
    ['zero MEDIA_RECOVERY_MAX_ATTEMPTS', { MEDIA_RECOVERY_MAX_ATTEMPTS: '0' }, /MEDIA_RECOVERY_MAX_ATTEMPTS/i],
    ['too-large MEDIA_RECOVERY_MAX_ATTEMPTS', { MEDIA_RECOVERY_MAX_ATTEMPTS: '11' }, /MEDIA_RECOVERY_MAX_ATTEMPTS/i],
    ['too-short RECONCILIATION_LEASE_MS', { RECONCILIATION_LEASE_MS: '5000' }, /RECONCILIATION_LEASE_MS/i],
    ['too-large RECONCILIATION_LEASE_MS', { RECONCILIATION_LEASE_MS: '900000' }, /RECONCILIATION_LEASE_MS/i],
    ['weak BCRYPT_ROUNDS=4', { BCRYPT_ROUNDS: '4' }, /BCRYPT_ROUNDS.*at least 10/i],
    ['weak BCRYPT_ROUNDS=9', { BCRYPT_ROUNDS: '9' }, /BCRYPT_ROUNDS.*at least 10/i],
    ['EMAIL_ENABLED=false', { EMAIL_ENABLED: 'false' }, /EMAIL_ENABLED must be true/i],
    ['placeholder EMAIL_API_KEY', { EMAIL_API_KEY: 're_replace_with_resend_api_key' }, /EMAIL_API_KEY.*real provider key/i],
    ['short EMAIL_API_KEY', { EMAIL_API_KEY: 'short' }, /EMAIL_API_KEY is required/i],
    ['invalid EMAIL_FROM_ADDRESS', { EMAIL_FROM_ADDRESS: 'not-an-email' }, /EMAIL_FROM_ADDRESS/i],
    [
      'identical JWT and guest secrets',
      {
        JWT_ACCESS_SECRET: 'shared-secret-value-longer-than-32-characters-123456',
        GUEST_TOKEN_SECRET: 'shared-secret-value-longer-than-32-characters-123456',
      },
      /GUEST_TOKEN_SECRET must be distinct from JWT_ACCESS_SECRET/i,
    ],
    ['short JWT_ACCESS_SECRET', { JWT_ACCESS_SECRET: 'too-short' }, /JWT_ACCESS_SECRET must be at least 32/i],
    ['short GUEST_TOKEN_SECRET', { GUEST_TOKEN_SECRET: 'too-short' }, /GUEST_TOKEN_SECRET must be at least 32/i],
  ])('rejects %s in production without leaking secrets', (_label, override, pattern) => {
    let caught = null;
    try {
      loadEnv({ ...BASE_PROD_ENV, ...override });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeTruthy();
    expect(caught.message).toMatch(pattern);
    // Ensure secret values are never echoed in validation errors
    expect(caught.message).not.toContain('SuperSecretDbPass!');
    expect(caught.message).not.toContain('SuperSecretCloudinaryValue');
    expect(caught.message).not.toContain('SuperSecretRazorpayKey');
    expect(caught.message).not.toContain('SuperSecretWebhookKey');
    expect(caught.message).not.toContain('SuperSecretEmailKey123');
    expect(caught.message).not.toContain('shared-secret-value-longer-than-32-characters-123456');
    expect(caught.message).not.toContain('rzp_test_SecretTestKey');
  });
});
