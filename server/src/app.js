import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { getEnv } from './config/env.js';
import { requestId } from './middleware/requestId.js';
import { requestLogger } from './middleware/requestLogger.js';
import { apiRateLimiter } from './middleware/rateLimit.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import healthRoutes from './routes/health.routes.js';
import { createApiV1Routes } from './routes/index.js';
import { razorpayWebhookRoutes } from './modules/payments/webhook.routes.js';

export function createApp() {
  const env = getEnv();
  const app = express();

  app.set('trust proxy', env.trustProxy);
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(requestLogger);
  app.use(helmet());

  app.use(
    cors({
      origin(origin, callback) {
        // Allow non-browser clients (curl, health checks, server-to-server)
        if (!origin || env.allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        const err = new Error('Origin is not allowed by CORS');
        err.code = 'CORS_ORIGIN_DENIED';
        return callback(err);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Request-Id',
        'Idempotency-Key',
        'X-Guest-Token',
        'X-Requested-With',
      ],
    })
  );

  // Mount raw-body webhook routes BEFORE global express.json() so HMAC verifies exact bytes
  // and outside apiRateLimiter so Razorpay retries are not throttled.
  app.use('/api/v1/webhooks', razorpayWebhookRoutes);

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());

  // Health/readiness probes are mounted outside API rate limit
  app.use('/', healthRoutes);

  app.use('/api/v1', apiRateLimiter(), createApiV1Routes(env));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
