import { getEnv } from '../config/env.js';
import { connectDB, disconnectDB } from '../config/db.js';
import { ensureDatabaseIndexes } from '../config/indexes.js';
import { logger } from '../config/logger.js';

async function main() {
  const env = getEnv();
  await connectDB(env.MONGODB_URI);
  try {
    const result = await ensureDatabaseIndexes();
    logger.info(
      { totalModels: result.totalModels },
      'All declared database indexes are initialized'
    );
  } finally {
    await disconnectDB();
  }
}

main().catch((err) => {
  logger.fatal({ err: err?.message }, 'Failed to ensure database indexes');
  process.exit(1);
});
