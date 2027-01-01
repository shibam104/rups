import pino from 'pino';

export const REDACT_FIELDS = Object.freeze([
  'password',
  'passwordHash',
  'passwordConfirmation',
  'confirmPassword',
  'currentPassword',
  'newPassword',
  'ADMIN_SEED_PASSWORD',
  'token',
  'refreshToken',
  'refresh_token',
  'accessToken',
  'access_token',
  'tokenHash',
  'guestToken',
  'guestAccessToken',
  'guestAccessTokenHash',
  'apiKey',
  'api_key',
  'API_KEY',
  'apiSecret',
  'api_secret',
  'API_SECRET',
  'clientSecret',
  'client_secret',
  'CLIENT_SECRET',
  'keySecret',
  'key_secret',
  'webhookSecret',
  'webhook_secret',
  'authorization',
  'Authorization',
  'cookie',
  'Cookie',
  'razorpayKeySecret',
  'razorpayWebhookSecret',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'cloudinaryApiSecret',
  'CLOUDINARY_API_SECRET',
  'emailApiKey',
  'EMAIL_API_KEY',
  'JWT_ACCESS_SECRET',
  'GUEST_TOKEN_SECRET',
  'email',
  'phone',
  'credentials',
]);

// Header/property keys containing hyphens require bracket-quoted syntax in fast-redact.
export const BRACKET_REDACT_FIELDS = Object.freeze(['set-cookie', 'Set-Cookie']);

export const redactPaths = Object.freeze([
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-razorpay-signature"]',
  'req.headers["x-guest-token"]',
  'res.headers["set-cookie"]',
  ...REDACT_FIELDS,
  ...REDACT_FIELDS.map((field) => `*.${field}`),
  ...REDACT_FIELDS.map((field) => `req.body.${field}`),
  ...REDACT_FIELDS.map((field) => `body.${field}`),
  ...REDACT_FIELDS.map((field) => `*.*.${field}`),
  ...REDACT_FIELDS.map((field) => `*.[*].${field}`),
  ...BRACKET_REDACT_FIELDS.flatMap((field) => [
    `["${field}"]`,
    `*["${field}"]`,
    `req.body["${field}"]`,
    `body["${field}"]`,
    `*.*["${field}"]`,
    `*.[*]["${field}"]`,
  ]),
  'req.body.guest.email',
  'req.body.guest.phone',
  'req.body.guest.name',
  '*.customerSnapshot.email',
  '*.customerSnapshot.phone',
]);

export function createLogger(options = {}, destination = undefined) {
  const config = {
    level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
    base: {
      service: 'cosmetics-store-api',
      env: process.env.NODE_ENV || 'development',
    },
    redact: {
      paths: [...redactPaths],
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    ...options,
  };
  return destination ? pino(config, destination) : pino(config);
}

export const logger = createLogger();
