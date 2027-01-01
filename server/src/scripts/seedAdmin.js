import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { connectDB, disconnectDB } from '../config/db.js';
import { ensureDatabaseIndexes } from '../config/indexes.js';
import { logger } from '../config/logger.js';
import { User } from '../modules/users/user.model.js';

export const MIN_ADMIN_SEED_PASSWORD_LENGTH = 12;
export const ADMIN_SEED_CONFIRM_VALUE = 'CREATE_INITIAL_ADMIN';

/**
 * Validates admin seed environment variables without ever printing or echoing secrets.
 * In production (`NODE_ENV=production`), explicit confirmation via
 * `ADMIN_SEED_CONFIRM=CREATE_INITIAL_ADMIN` is mandatory.
 */
export function validateSeedAdminEnv(source = process.env, nodeEnv = source.NODE_ENV) {
  const name = (source.ADMIN_SEED_NAME || '').trim() || 'Store Admin';
  const rawEmail = typeof source.ADMIN_SEED_EMAIL === 'string' ? source.ADMIN_SEED_EMAIL.trim().toLowerCase() : '';
  const password = typeof source.ADMIN_SEED_PASSWORD === 'string' ? source.ADMIN_SEED_PASSWORD : '';
  const confirm = typeof source.ADMIN_SEED_CONFIRM === 'string' ? source.ADMIN_SEED_CONFIRM.trim() : '';

  const emailCheck = z.string().email().max(160).safeParse(rawEmail);
  if (!emailCheck.success) {
    throw new Error('ADMIN_SEED_EMAIL must be a valid email address');
  }

  if (password.length < MIN_ADMIN_SEED_PASSWORD_LENGTH || password.length > 128) {
    throw new Error(
      `ADMIN_SEED_PASSWORD must be between ${MIN_ADMIN_SEED_PASSWORD_LENGTH} and 128 characters`
    );
  }

  if (nodeEnv === 'production' && confirm !== ADMIN_SEED_CONFIRM_VALUE) {
    throw new Error(
      `Production admin seeding requires explicit confirmation: set ADMIN_SEED_CONFIRM=${ADMIN_SEED_CONFIRM_VALUE}`
    );
  }

  return { name, email: emailCheck.data, password };
}

export async function runSeedAdmin({
  source = process.env,
  env = getEnv(),
  userModel = User,
  log = logger,
} = {}) {
  const { name, email, password } = validateSeedAdminEnv(source, env.NODE_ENV);

  const existing = await userModel.findOne({ email }).select('_id role').lean();
  if (existing) {
    log.info({ alreadyExists: true, existingRole: existing.role }, 'Admin seed skipped: account already exists');
    return { created: false, reason: 'already_exists' };
  }

  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
  await userModel.create({
    name,
    email,
    passwordHash,
    role: 'admin',
    isActive: true,
  });

  log.info({ created: true, role: 'admin' }, 'Initial admin account created successfully');
  return { created: true };
}

async function main() {
  // Validate credentials and production confirmation BEFORE connecting to MongoDB
  validateSeedAdminEnv(process.env, process.env.NODE_ENV);
  const env = getEnv();
  validateSeedAdminEnv(process.env, env.NODE_ENV);

  await connectDB(env.MONGODB_URI);
  try {
    await ensureDatabaseIndexes();
    await runSeedAdmin({ source: process.env, env });
  } finally {
    await disconnectDB();
  }
}

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main().catch((err) => {
    logger.error({ err: err.message }, 'Admin seeding failed');
    process.exit(1);
  });
}
