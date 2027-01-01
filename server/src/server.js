import http from 'node:http';
import { getEnv } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';
import { ensureDatabaseIndexes } from './config/indexes.js';
import { logger } from './config/logger.js';
import { ensureDefaultSettings } from './modules/settings/settings.service.js';
import { createReconciliationScheduler } from './jobs/scheduler.js';
import { createApp } from './app.js';

let server = null;
let reconciliationScheduler = null;
let isShuttingDown = false;

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info({ signal }, 'Shutdown signal received; closing gracefully');

  const forceTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, 10000);
  forceTimer.unref();

  try {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      logger.info('HTTP server closed');
    }
    if (reconciliationScheduler) {
      await reconciliationScheduler.stop();
    }
    await disconnectDB();
    clearTimeout(forceTimer);
    process.exit(0);
  } catch (err) {
    logger.error({ err: err.message }, 'Error during shutdown');
    process.exit(1);
  }
}

async function bootstrap() {
  const env = getEnv();

  // Fail fast if MongoDB is unreachable, lacks replica-set transactions, or cannot build required indexes
  await connectDB(env.MONGODB_URI);
  await ensureDatabaseIndexes();
  await ensureDefaultSettings();

  const app = createApp();
  server = http.createServer(app);

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API server listening');
  });

  if (env.RECONCILIATION_ENABLED) {
    reconciliationScheduler = createReconciliationScheduler({
      intervalMs: env.RECONCILIATION_INTERVAL_MS,
      batchSize: env.RECONCILIATION_BATCH_SIZE,
      leaseMs: env.RECONCILIATION_LEASE_MS,
    });
    reconciliationScheduler.start();
  } else {
    logger.info('Reconciliation scheduler disabled by RECONCILIATION_ENABLED=false');
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    logger.fatal({ reason: reason instanceof Error ? reason.message : reason }, 'Unhandled rejection');
    shutdown('unhandledRejection');
  });

  process.on('uncaughtException', (err) => {
    logger.fatal({ err: err.message, stack: err.stack }, 'Uncaught exception');
    shutdown('uncaughtException');
  });
}

bootstrap().catch((err) => {
  logger.fatal({ err: err.message }, 'Failed to start server');
  process.exit(1);
});
