import crypto from 'node:crypto';
import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';
import { getEnv } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../utils/AppError.js';
import { RateLimitEntry } from './rateLimitEntry.model.js';

function normalizeClientIp(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') {
    return 'unknown';
  }
  const trimmed = rawIp.trim();
  if (!trimmed) {
    return 'unknown';
  }
  // Normalize IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 -> 127.0.0.1)
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

function hashStorageKey(prefix, rawKey) {
  const digest = crypto.createHash('sha256').update(String(rawKey)).digest('hex').slice(0, 32);
  return `${prefix}:${digest}`;
}

/**
 * Shared MongoDB-backed fixed-window store compatible with express-rate-limit v7.
 *
 * - Uses an atomic aggregation-pipeline findOneAndUpdate with upsert so window
 *   rollover is exact regardless of MongoDB's ~60s TTL sweep interval.
 * - Retries once on transient E11000 duplicate-key races during simultaneous first hits.
 * - Stores SHA-256 hashed keys rather than raw client IP addresses.
 * - Fails closed (throws 503 RATE_LIMIT_STORE_UNAVAILABLE) whenever MongoDB is
 *   disconnected or errors, so store outages never silently bypass rate limiting.
 */
export class MongoRateLimitStore {
  constructor({
    prefix = 'rl',
    windowMs = null,
    getWindowMs = () => getEnv().RATE_LIMIT_WINDOW_MS,
    model = RateLimitEntry,
    nowFn = () => new Date(),
  } = {}) {
    this.prefix = prefix;
    this.windowMs = windowMs;
    this.getWindowMs = getWindowMs;
    this.model = model;
    this.nowFn = nowFn;
    this.localKeys = false;
  }

  resolveWindowMs() {
    const value = this.windowMs ?? this.getWindowMs();
    if (!Number.isFinite(value) || value < 1000) {
      throw new Error(`Invalid rate-limit windowMs: ${String(value)}`);
    }
    return Math.floor(value);
  }

  buildKey(key) {
    return hashStorageKey(this.prefix, key);
  }

  async get(key) {
    if (mongoose.connection.readyState !== 1) {
      throw new AppError(
        'RATE_LIMIT_STORE_UNAVAILABLE',
        'Request throttling service is temporarily unavailable.',
        503
      );
    }
    const storageKey = this.buildKey(key);
    const now = this.nowFn();
    const doc = await this.model.findOne({ key: storageKey }).lean();
    if (!doc || !(doc.resetAt > now)) {
      return undefined;
    }
    return { totalHits: doc.hits, resetTime: doc.resetAt };
  }

  async increment(key) {
    if (mongoose.connection.readyState !== 1) {
      logger.error(
        { prefix: this.prefix, readyState: mongoose.connection.readyState },
        'Rate-limit store unavailable: MongoDB is not connected'
      );
      throw new AppError(
        'RATE_LIMIT_STORE_UNAVAILABLE',
        'Request throttling service is temporarily unavailable.',
        503
      );
    }

    const storageKey = this.buildKey(key);
    const windowMs = this.resolveWindowMs();
    const now = this.nowFn();
    const nextResetAt = new Date(now.getTime() + windowMs);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const doc = await this.model.findOneAndUpdate(
          { key: storageKey },
          [
            {
              $set: {
                hits: {
                  $cond: [
                    { $gt: [{ $ifNull: ['$resetAt', new Date(0)] }, now] },
                    { $add: [{ $ifNull: ['$hits', 0] }, 1] },
                    1,
                  ],
                },
                resetAt: {
                  $cond: [
                    { $gt: [{ $ifNull: ['$resetAt', new Date(0)] }, now] },
                    '$resetAt',
                    nextResetAt,
                  ],
                },
                expiresAt: {
                  $cond: [
                    { $gt: [{ $ifNull: ['$resetAt', new Date(0)] }, now] },
                    '$resetAt',
                    nextResetAt,
                  ],
                },
              },
            },
          ],
          {
            upsert: true,
            updatePipeline: true,
            returnDocument: 'after',
            lean: true,
          }
        );

        return {
          totalHits: doc.hits,
          resetTime: doc.resetAt,
        };
      } catch (err) {
        if (err?.code === 11000 && attempt === 0) {
          // Concurrent initial upsert created the key — retry once to increment atomically
          continue;
        }
        logger.error(
          { prefix: this.prefix, err: err?.message || 'Rate-limit store error' },
          'Rate-limit store increment failed; failing closed'
        );
        throw new AppError(
          'RATE_LIMIT_STORE_UNAVAILABLE',
          'Request throttling service is temporarily unavailable.',
          503
        );
      }
    }

    throw new AppError(
      'RATE_LIMIT_STORE_UNAVAILABLE',
      'Request throttling service is temporarily unavailable.',
      503
    );
  }

  async decrement(key) {
    if (mongoose.connection.readyState !== 1) {
      return;
    }
    const storageKey = this.buildKey(key);
    const now = this.nowFn();
    try {
      await this.model.updateOne(
        { key: storageKey, resetAt: { $gt: now }, hits: { $gt: 0 } },
        { $inc: { hits: -1 } }
      );
    } catch (err) {
      logger.warn(
        { prefix: this.prefix, err: err?.message },
        'Rate-limit store decrement failed'
      );
    }
  }

  async resetKey(key) {
    if (mongoose.connection.readyState !== 1) {
      return;
    }
    const storageKey = this.buildKey(key);
    await this.model.deleteOne({ key: storageKey });
  }
}

function createSharedLimiter({
  prefix,
  getMax,
  code,
  message,
  keyByUserAndIp = false,
  windowMs = null,
  forceEnable = false,
  store = null,
  nowFn = () => new Date(),
  validate = undefined,
}) {
  const activeStore =
    store ??
    new MongoRateLimitStore({
      prefix,
      windowMs,
      getWindowMs: () => getEnv().RATE_LIMIT_WINDOW_MS,
      nowFn,
    });

  return rateLimit({
    // Default placeholder; MongoRateLimitStore returns authoritative resetTime from RATE_LIMIT_WINDOW_MS
    windowMs: windowMs ?? 15 * 60 * 1000,
    limit: () => getMax(getEnv()),
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: false,
    store: activeStore,
    skip: () => !forceEnable && getEnv().isTest,
    keyGenerator: (req) => {
      const ip = normalizeClientIp(req.ip);
      if (keyByUserAndIp && req.user?.id) {
        return `user:${req.user.id}|ip:${ip}`;
      }
      return `ip:${ip}`;
    },
    ...(validate !== undefined ? { validate } : {}),
    handler: (limitReq, limitRes) => {
      limitRes.status(429).json({
        success: false,
        error: { code, message },
        meta: { requestId: limitReq.id || null },
      });
    },
  });
}

export function apiRateLimiter(options = {}) {
  return createSharedLimiter({
    prefix: options.prefix || 'rl:api',
    getMax: options.getMax || ((env) => env.RATE_LIMIT_MAX),
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many requests. Please try again later.',
    windowMs: options.windowMs ?? null,
    forceEnable: Boolean(options.forceEnable),
    store: options.store ?? null,
    nowFn: options.nowFn,
    validate: options.validate,
  });
}

const AUTH_BUCKET_CONFIG = Object.freeze({
  login: {
    getMax: (env) => env.AUTH_LOGIN_RATE_LIMIT_MAX,
    code: 'AUTH_RATE_LIMIT_EXCEEDED',
    message: 'Too many login attempts. Please try again later.',
  },
  register: {
    getMax: (env) => env.AUTH_REGISTER_RATE_LIMIT_MAX,
    code: 'AUTH_RATE_LIMIT_EXCEEDED',
    message: 'Too many registration attempts. Please try again later.',
  },
  refresh: {
    getMax: (env) => env.AUTH_REFRESH_RATE_LIMIT_MAX,
    code: 'AUTH_RATE_LIMIT_EXCEEDED',
    message: 'Too many session refresh attempts. Please try again later.',
  },
  passwordChange: {
    getMax: (env) => env.AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX,
    code: 'AUTH_RATE_LIMIT_EXCEEDED',
    message: 'Too many password change attempts. Please try again later.',
  },
  logout: {
    getMax: (env) => env.AUTH_LOGOUT_RATE_LIMIT_MAX,
    code: 'AUTH_RATE_LIMIT_EXCEEDED',
    message: 'Too many logout requests. Please try again later.',
  },
});

export function authRateLimiter(bucket = 'login', options = {}) {
  const bucketConfig = AUTH_BUCKET_CONFIG[bucket];
  if (!bucketConfig) {
    throw new Error(`Unknown auth rate-limit bucket: ${String(bucket)}`);
  }
  const scopeKey = options.scopeKey || 'default';
  return createSharedLimiter({
    prefix: options.prefix || `rl:auth:${scopeKey}:${bucket}`,
    getMax: options.getMax || bucketConfig.getMax,
    code: bucketConfig.code,
    message: bucketConfig.message,
    keyByUserAndIp: Boolean(options.keyByUserAndIp ?? bucket === 'passwordChange'),
    windowMs: options.windowMs ?? null,
    forceEnable: Boolean(options.forceEnable),
    store: options.store ?? null,
    nowFn: options.nowFn,
    validate: options.validate,
  });
}
