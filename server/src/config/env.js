import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const MIN_PRODUCTION_BCRYPT_ROUNDS = 10;
export const MIN_RAZORPAY_TIMEOUT_MS = 1_000;
export const DEFAULT_RAZORPAY_TIMEOUT_MS = 10_000;
export const MAX_RAZORPAY_TIMEOUT_MS = 15_000;

function isLoopbackOrLocalHostname(rawHostname) {
  if (!rawHostname || typeof rawHostname !== 'string') return true;
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    return true;
  }
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return true;
  }
  return false;
}

/**
 * Extracts hostnames from mongodb:// or mongodb+srv:// URIs without ever
 * exposing credentials or the raw URI string in error messages.
 */
function parseMongoHosts(uri) {
  const schemeMatch = uri.match(/^mongodb(\+srv)?:\/\/(.+)$/i);
  if (!schemeMatch) {
    return null;
  }
  const withoutQuery = schemeMatch[2].split('?')[0];
  const slashIdx = withoutQuery.indexOf('/');
  const authority = slashIdx === -1 ? withoutQuery : withoutQuery.slice(0, slashIdx);
  const atIdx = authority.lastIndexOf('@');
  const hostSection = atIdx === -1 ? authority : authority.slice(atIdx + 1);
  if (!hostSection) {
    return null;
  }

  const hosts = [];
  for (const rawEntry of hostSection.split(',')) {
    const entry = rawEntry.trim();
    if (!entry) return null;
    if (entry.startsWith('[')) {
      const closeIdx = entry.indexOf(']');
      if (closeIdx === -1) return null;
      hosts.push(entry.slice(1, closeIdx));
    } else {
      const colonIdx = entry.lastIndexOf(':');
      hosts.push(colonIdx === -1 ? entry : entry.slice(0, colonIdx));
    }
  }
  return hosts.length > 0 ? hosts : null;
}

const COOKIE_NAME_REGEX = /^[A-Za-z0-9_-]+$/;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  // Explicit proxy hop trust ('false' when directly exposed; '1', '2', or '3' matching exact proxy hops).
  // Never accepts wildcard 'true'. Required explicitly in production.
  TRUST_PROXY: z.enum(['false', '1', '2', '3']).optional(),

  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),

  JWT_ACCESS_SECRET: z
    .string()
    .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters long'),
  GUEST_TOKEN_SECRET: z
    .string()
    .min(32, 'GUEST_TOKEN_SECRET must be at least 32 characters long'),
  JWT_ACCESS_EXPIRES_IN: z.string().min(1).default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  REFRESH_COOKIE_NAME: z
    .string()
    .min(1)
    .regex(COOKIE_NAME_REGEX, 'REFRESH_COOKIE_NAME contains invalid cookie characters')
    .default('refresh_token'),
  STOREFRONT_REFRESH_COOKIE_NAME: z
    .string()
    .min(1)
    .regex(
      COOKIE_NAME_REGEX,
      'STOREFRONT_REFRESH_COOKIE_NAME contains invalid cookie characters'
    )
    .default('sf_refresh_token'),
  ADMIN_REFRESH_COOKIE_NAME: z
    .string()
    .min(1)
    .regex(COOKIE_NAME_REGEX, 'ADMIN_REFRESH_COOKIE_NAME contains invalid cookie characters')
    .default('adm_refresh_token'),
  // Optional override for non-production environments; production requires true.
  // Staging defaults to true when STOREFRONT_ORIGIN or ADMIN_ORIGIN uses HTTPS.
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),

  STOREFRONT_ORIGIN: z.string().url('STOREFRONT_ORIGIN must be a valid URL'),
  ADMIN_ORIGIN: z.string().url('ADMIN_ORIGIN must be a valid URL'),

  ONLINE_RESERVATION_TTL_MINUTES: z.coerce.number().int().min(5).max(120).default(15),
  PICKUP_RESERVATION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  MAX_ACTIVE_GUEST_PICKUP_ORDERS: z.coerce.number().int().min(1).max(20).default(2),
  MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS: z.coerce.number().int().min(1).max(20).default(2),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(15 * 60 * 1000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(200),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(15),
  AUTH_LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).optional(),
  AUTH_REGISTER_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(10),
  AUTH_REFRESH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(30),
  AUTH_PASSWORD_CHANGE_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(5),
  AUTH_LOGOUT_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(30),

  MEDIA_RECOVERY_STALE_MS: z.coerce.number().int().min(30_000).max(86_400_000).default(300_000),
  MEDIA_RECOVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),

  CLOUDINARY_CLOUD_NAME: z.string().trim().min(1, 'CLOUDINARY_CLOUD_NAME is required'),
  CLOUDINARY_API_KEY: z.string().trim().min(1, 'CLOUDINARY_API_KEY is required'),
  CLOUDINARY_API_SECRET: z.string().trim().min(1, 'CLOUDINARY_API_SECRET is required'),

  RAZORPAY_KEY_ID: z.string().trim().min(1, 'RAZORPAY_KEY_ID is required'),
  RAZORPAY_KEY_SECRET: z.string().trim().min(1, 'RAZORPAY_KEY_SECRET is required'),
  RAZORPAY_WEBHOOK_SECRET: z.string().trim().min(1, 'RAZORPAY_WEBHOOK_SECRET is required'),
  // Finite Razorpay provider timeout in ms; strictly bounded well below the 30s initiation lease.
  // Required explicitly in production; defaults to 10000ms in development/test/staging.
  RAZORPAY_TIMEOUT_MS: z
    .preprocess((val) => {
      if (val === undefined) return undefined;
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed === '') return '';
        if (!/^-?\d+$/.test(trimmed)) return NaN;
        return Number(trimmed);
      }
      if (typeof val === 'number') return val;
      return NaN;
    }, z.number().int().min(MIN_RAZORPAY_TIMEOUT_MS).max(MAX_RAZORPAY_TIMEOUT_MS))
    .optional(),

  RECONCILIATION_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  RECONCILIATION_INTERVAL_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(60_000),
  RECONCILIATION_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  RECONCILIATION_LEASE_MS: z.coerce.number().int().min(15_000).max(600_000).default(120_000),

  // Email notifications (Resend transactional adapter; core commerce continues when disabled in non-prod)
  EMAIL_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  EMAIL_PROVIDER: z.enum(['resend']).default('resend'),
  EMAIL_API_KEY: z.string().trim().default(''),
  EMAIL_FROM_ADDRESS: z.string().trim().default(''),
  EMAIL_FROM_NAME: z.string().trim().min(1).max(100).default('Cosmetics Store'),
  STORE_PUBLIC_NAME: z.string().trim().min(1).max(120).default('Cosmetics Store'),
  STORE_PICKUP_ADDRESS: z.string().trim().max(300).default('In-store pickup counter'),
  STORE_CONTACT_EMAIL: z.string().trim().max(150).default(''),
  STORE_CONTACT_PHONE: z.string().trim().max(40).default(''),
  EMAIL_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  EMAIL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),
}).superRefine((data, ctx) => {
  const cookieNames = [
    data.REFRESH_COOKIE_NAME,
    data.STOREFRONT_REFRESH_COOKIE_NAME,
    data.ADMIN_REFRESH_COOKIE_NAME,
  ];
  if (new Set(cookieNames).size !== cookieNames.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['STOREFRONT_REFRESH_COOKIE_NAME'],
      message:
        'REFRESH_COOKIE_NAME, STOREFRONT_REFRESH_COOKIE_NAME, and ADMIN_REFRESH_COOKIE_NAME must all be distinct',
    });
  }

  if (data.EMAIL_ENABLED) {
    if (!data.EMAIL_API_KEY || data.EMAIL_API_KEY.length < 8) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_API_KEY'],
        message: 'EMAIL_API_KEY is required when EMAIL_ENABLED=true',
      });
    }
    const emailCheck = z.string().email().safeParse(data.EMAIL_FROM_ADDRESS);
    if (!emailCheck.success) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_FROM_ADDRESS'],
        message: 'EMAIL_FROM_ADDRESS must be a valid verified email when EMAIL_ENABLED=true',
      });
    }
  }

  // Strict production-only safety checks.
  // Development, test, and staging remain flexible (e.g. staging may use Razorpay test mode and optional email).
  if (data.NODE_ENV === 'production') {
    if (!data.TRUST_PROXY) {
      ctx.addIssue({
        code: 'custom',
        path: ['TRUST_PROXY'],
        message:
          'TRUST_PROXY must be explicitly configured in production (false, 1, 2, or 3) to match the proxy hop count',
      });
    }

    if (data.COOKIE_SECURE === 'false') {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE cannot be false in production',
      });
    }

    for (const originField of ['STOREFRONT_ORIGIN', 'ADMIN_ORIGIN']) {
      let parsedOrigin;
      try {
        parsedOrigin = new URL(data[originField]);
      } catch {
        continue; // Already reported by .url() validator
      }
      if (parsedOrigin.protocol !== 'https:') {
        ctx.addIssue({
          code: 'custom',
          path: [originField],
          message: `${originField} must use HTTPS in production`,
        });
      }
      if (isLoopbackOrLocalHostname(parsedOrigin.hostname)) {
        ctx.addIssue({
          code: 'custom',
          path: [originField],
          message: `${originField} must not point to localhost or a loopback host in production`,
        });
      }
    }

    if (data.STOREFRONT_ORIGIN === data.ADMIN_ORIGIN) {
      ctx.addIssue({
        code: 'custom',
        path: ['ADMIN_ORIGIN'],
        message: 'STOREFRONT_ORIGIN and ADMIN_ORIGIN must be distinct exact origins in production',
      });
    }

    const mongoHosts = parseMongoHosts(data.MONGODB_URI);
    if (!mongoHosts) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGODB_URI'],
        message: 'MONGODB_URI must be a valid mongodb:// or mongodb+srv:// URI in production',
      });
    } else if (mongoHosts.some((host) => isLoopbackOrLocalHostname(host))) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGODB_URI'],
        message: 'MONGODB_URI must not point to localhost or a loopback host in production',
      });
    }

    if (!data.RAZORPAY_KEY_ID.startsWith('rzp_live_')) {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_KEY_ID'],
        message: 'RAZORPAY_KEY_ID must be a live-mode key (rzp_live_*) in production',
      });
    }

    if (data.RAZORPAY_TIMEOUT_MS === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_TIMEOUT_MS'],
        message: `RAZORPAY_TIMEOUT_MS must be explicitly configured in production (${MIN_RAZORPAY_TIMEOUT_MS}-${MAX_RAZORPAY_TIMEOUT_MS} ms)`,
      });
    }

    if (data.BCRYPT_ROUNDS < MIN_PRODUCTION_BCRYPT_ROUNDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['BCRYPT_ROUNDS'],
        message: `BCRYPT_ROUNDS must be at least ${MIN_PRODUCTION_BCRYPT_ROUNDS} in production (recommended: 12)`,
      });
    }

    if (!data.EMAIL_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_ENABLED'],
        message: 'EMAIL_ENABLED must be true in production with valid provider settings',
      });
    } else if (data.EMAIL_API_KEY.startsWith('re_replace_with_')) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_API_KEY'],
        message: 'EMAIL_API_KEY must be set to a real provider key in production',
      });
    }

    if (data.JWT_ACCESS_SECRET === data.GUEST_TOKEN_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['GUEST_TOKEN_SECRET'],
        message: 'GUEST_TOKEN_SECRET must be distinct from JWT_ACCESS_SECRET in production',
      });
    }
  }
});

export function loadEnv(source = process.env) {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  const isProduction = parsed.data.NODE_ENV === 'production';
  const isStaging = parsed.data.NODE_ENV === 'staging';
  const hasHttpsOrigin =
    parsed.data.STOREFRONT_ORIGIN.startsWith('https://') ||
    parsed.data.ADMIN_ORIGIN.startsWith('https://');
  const trustProxy =
    parsed.data.TRUST_PROXY && parsed.data.TRUST_PROXY !== 'false'
      ? Number(parsed.data.TRUST_PROXY)
      : false;
  const cookieSecure = isProduction
    ? true
    : parsed.data.COOKIE_SECURE !== undefined
      ? parsed.data.COOKIE_SECURE === 'true'
      : isStaging && hasHttpsOrigin;

  return Object.freeze({
    ...parsed.data,
    AUTH_LOGIN_RATE_LIMIT_MAX:
      parsed.data.AUTH_LOGIN_RATE_LIMIT_MAX ?? parsed.data.AUTH_RATE_LIMIT_MAX,
    RAZORPAY_TIMEOUT_MS: parsed.data.RAZORPAY_TIMEOUT_MS ?? DEFAULT_RAZORPAY_TIMEOUT_MS,
    isProduction,
    isStaging,
    isTest: parsed.data.NODE_ENV === 'test',
    suppressErrorDetails: isProduction || isStaging,
    trustProxy,
    cookieSecure,
    cloudinaryEnvPrefix: isProduction ? 'prod' : isStaging ? 'staging' : 'dev',
    allowedOrigins: Object.freeze(
      Array.from(new Set([parsed.data.STOREFRONT_ORIGIN, parsed.data.ADMIN_ORIGIN]))
    ),
  });
}

let cachedEnv = null;

export function getEnv() {
  if (!cachedEnv) {
    cachedEnv = loadEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache() {
  cachedEnv = null;
}
