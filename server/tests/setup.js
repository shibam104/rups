import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { resetEnvCache } from '../src/config/env.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { ensureDefaultSettings } from '../src/modules/settings/settings.service.js';

let replSet = null;

export function applyTestEnv(mongoUri) {
  process.env.NODE_ENV = 'test';
  process.env.PORT = '5001';
  process.env.LOG_LEVEL = 'silent';
  process.env.MONGODB_URI = mongoUri;
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-key-with-more-than-32-characters-12345';
  process.env.GUEST_TOKEN_SECRET = 'test-guest-token-hmac-secret-with-more-than-32-chars-67890';
  process.env.JWT_ACCESS_EXPIRES_IN = '15m';
  process.env.REFRESH_TOKEN_TTL_DAYS = '7';
  process.env.REFRESH_COOKIE_NAME = 'refresh_token';
  process.env.STOREFRONT_REFRESH_COOKIE_NAME = 'sf_refresh_token';
  process.env.ADMIN_REFRESH_COOKIE_NAME = 'adm_refresh_token';
  process.env.TRUST_PROXY = 'false';
  delete process.env.COOKIE_SECURE;
  process.env.BCRYPT_ROUNDS = '4';
  process.env.STOREFRONT_ORIGIN = 'http://localhost:5173';
  process.env.ADMIN_ORIGIN = 'http://localhost:5174';
  process.env.ONLINE_RESERVATION_TTL_MINUTES = '15';
  process.env.PICKUP_RESERVATION_TTL_HOURS = '24';
  process.env.MAX_ACTIVE_GUEST_PICKUP_ORDERS = '2';
  process.env.MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS = '2';
  process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
  process.env.CLOUDINARY_API_KEY = 'test-api-key';
  process.env.CLOUDINARY_API_SECRET = 'test-api-secret';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_demo_key_id';
  process.env.RAZORPAY_KEY_SECRET = 'test-razorpay-key-secret-value';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'test-razorpay-webhook-secret-value';
  process.env.RAZORPAY_TIMEOUT_MS = '10000';
  resetEnvCache();
}

export async function startTestDB() {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  const uri = replSet.getUri('cosmetics_test');
  applyTestEnv(uri);
  await connectDB(uri);
  await ensureDefaultSettings();
  return uri;
}

export async function clearTestDB() {
  const { collections } = mongoose.connection;
  await Promise.all(
    Object.values(collections).map((collection) => collection.deleteMany({}))
  );
  await ensureDefaultSettings();
}

export async function stopTestDB() {
  await disconnectDB();
  if (replSet) {
    await replSet.stop();
    replSet = null;
  }
}

export function extractCookieValue(setCookieHeader, cookieName = 'refresh_token') {
  if (!setCookieHeader) return null;
  const headers = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  const target = headers.find((h) => h.startsWith(`${cookieName}=`));
  if (!target) return null;
  const value = target.split(';')[0].slice(cookieName.length + 1);
  return value || null;
}

export function getCookieHeader(setCookieHeader, cookieName = 'refresh_token') {
  const value = extractCookieValue(setCookieHeader, cookieName);
  return value ? `${cookieName}=${value}` : null;
}
