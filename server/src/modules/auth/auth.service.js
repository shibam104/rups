import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { getEnv } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { User } from '../users/user.model.js';
import { RefreshToken } from './refreshToken.model.js';

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function generateOpaqueRefreshToken() {
  return crypto.randomBytes(48).toString('base64url');
}

function signAccessToken(user) {
  const env = getEnv();
  return jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
      type: 'access',
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
    }
  );
}

function computeRefreshExpiry() {
  const env = getEnv();
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + env.REFRESH_TOKEN_TTL_DAYS);
  return expiresAt;
}

async function issueSession(
  user,
  meta = {},
  existingFamilyId = null,
  dbSession = null,
  appScope = 'legacy'
) {
  const rawRefreshToken = generateOpaqueRefreshToken();
  const tokenHash = hashToken(rawRefreshToken);
  const familyId = existingFamilyId || crypto.randomUUID();
  const expiresAt = computeRefreshExpiry();

  const doc = {
    userId: user._id,
    appScope,
    tokenHash,
    familyId,
    userAgent: meta.userAgent ? String(meta.userAgent).slice(0, 512) : null,
    ipAddress: meta.ipAddress ? String(meta.ipAddress).slice(0, 64) : null,
    expiresAt,
  };

  if (dbSession) {
    await RefreshToken.create([doc], { session: dbSession });
  } else {
    await RefreshToken.create(doc);
  }

  const accessToken = signAccessToken(user);

  return {
    user: user.toSafeJSON(),
    accessToken,
    refreshToken: rawRefreshToken,
    refreshTokenHash: tokenHash,
    refreshExpiresAt: expiresAt,
  };
}

export async function register(
  { name, email, phone, password },
  meta = {},
  { appScope = 'legacy' } = {}
) {
  const existing = await User.findOne({ email }).select('_id').lean();
  if (existing) {
    throw new AppError('EMAIL_ALREADY_EXISTS', 'An account with this email already exists', 409);
  }

  const env = getEnv();
  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);

  const user = await User.create({
    name,
    email,
    phone: phone || null,
    passwordHash,
    role: 'customer',
    isActive: true,
    lastLoginAt: new Date(),
  });

  return issueSession(user, meta, null, null, appScope);
}

export async function login(
  { email, password },
  meta = {},
  { appScope = 'legacy', allowedRoles = null } = {}
) {
  const user = await User.findOne({ email }).select('+passwordHash');
  if (!user) {
    throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401);
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) {
    throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401);
  }

  if (!user.isActive) {
    throw new AppError('ACCOUNT_DISABLED', 'Your account has been disabled', 403);
  }

  if (Array.isArray(allowedRoles) && !allowedRoles.includes(user.role)) {
    throw new AppError(
      'AUTH_ROLE_NOT_ALLOWED',
      'This account is not permitted to sign in to this application',
      403
    );
  }

  user.lastLoginAt = new Date();
  await user.save();

  return issueSession(user, meta, null, null, appScope);
}

/**
 * Rotates a refresh token atomically inside a single MongoDB transaction:
 * 1. Verifies the token belongs to the requesting application scope (storefront vs admin vs legacy).
 * 2. Revokes the existing refresh token.
 * 3. Creates exactly one replacement token in the same family and scope.
 * 4. Updates the previous token's `replacedByHash`.
 *
 * If a previously revoked token is presented (replay/reuse attack),
 * the entire token family is revoked (committed) and 401 is thrown.
 */
export async function refresh(
  rawRefreshToken,
  meta = {},
  { appScope = 'legacy', allowedRoles = null } = {}
) {
  if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
    throw new AppError('REFRESH_TOKEN_REQUIRED', 'Refresh token is required', 401);
  }

  const tokenHash = hashToken(rawRefreshToken);
  const dbSession = await mongoose.startSession();
  let result = null;

  try {
    await dbSession.withTransaction(async () => {
      const now = new Date();
      const stored = await RefreshToken.findOne({ tokenHash }).session(dbSession);

      if (!stored) {
        result = {
          outcome: 'error',
          error: new AppError('INVALID_REFRESH_TOKEN', 'Invalid refresh token', 401),
        };
        return;
      }

      // Isolate storefront/admin/legacy tokens strictly — never rotate or revoke another app's family.
      const storedScope = stored.appScope || 'legacy';
      if (storedScope !== appScope) {
        result = {
          outcome: 'error',
          error: new AppError('INVALID_REFRESH_TOKEN', 'Invalid refresh token', 401),
        };
        return;
      }

      if (stored.revokedAt) {
        // Reuse detection: revoke every active token in the family and commit revocation
        await RefreshToken.updateMany(
          { familyId: stored.familyId, revokedAt: null },
          { $set: { revokedAt: now } },
          { session: dbSession }
        );
        result = {
          outcome: 'error',
          error: new AppError(
            'REFRESH_TOKEN_REUSED',
            'Refresh token has already been used. All sessions in this family were revoked.',
            401
          ),
        };
        return;
      }

      if (stored.expiresAt <= now) {
        await RefreshToken.updateOne(
          { _id: stored._id, revokedAt: null },
          { $set: { revokedAt: now } },
          { session: dbSession }
        );
        result = {
          outcome: 'error',
          error: new AppError('REFRESH_TOKEN_EXPIRED', 'Refresh token has expired', 401),
        };
        return;
      }

      const user = await User.findById(stored.userId).session(dbSession);
      if (!user || !user.isActive) {
        await RefreshToken.updateMany(
          { familyId: stored.familyId, revokedAt: null },
          { $set: { revokedAt: now } },
          { session: dbSession }
        );
        result = {
          outcome: 'error',
          error: new AppError(
            'AUTH_INVALID_USER',
            'Account is inactive or no longer exists',
            401
          ),
        };
        return;
      }

      if (Array.isArray(allowedRoles) && !allowedRoles.includes(user.role)) {
        await RefreshToken.updateMany(
          { familyId: stored.familyId, revokedAt: null },
          { $set: { revokedAt: now } },
          { session: dbSession }
        );
        result = {
          outcome: 'error',
          error: new AppError(
            'AUTH_ROLE_NOT_ALLOWED',
            'This account is not permitted to access this application',
            403
          ),
        };
        return;
      }

      // Atomically mark current token revoked only if still unrevoked
      const revoked = await RefreshToken.findOneAndUpdate(
        { _id: stored._id, revokedAt: null },
        { $set: { revokedAt: now } },
        { returnDocument: 'after', session: dbSession }
      );

      if (!revoked) {
        await RefreshToken.updateMany(
          { familyId: stored.familyId, revokedAt: null },
          { $set: { revokedAt: now } },
          { session: dbSession }
        );
        result = {
          outcome: 'error',
          error: new AppError(
            'REFRESH_TOKEN_REUSED',
            'Refresh token has already been used. All sessions in this family were revoked.',
            401
          ),
        };
        return;
      }

      const issuedSession = await issueSession(user, meta, stored.familyId, dbSession, appScope);
      const linkResult = await RefreshToken.updateOne(
        { _id: stored._id },
        { $set: { replacedByHash: issuedSession.refreshTokenHash } },
        { session: dbSession }
      );

      if (linkResult.matchedCount !== 1) {
        throw new Error('Failed to link replaced refresh token hash');
      }

      result = { outcome: 'rotated', session: issuedSession };
    });
  } finally {
    await dbSession.endSession();
  }

  if (!result || result.outcome === 'error') {
    throw (
      result?.error ||
      new AppError('REFRESH_FAILED', 'Unable to refresh authentication session', 500)
    );
  }

  // Only returned after the transaction has committed
  return result.session;
}

export async function logout(rawRefreshToken, { appScope = 'legacy' } = {}) {
  if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
    return;
  }

  const tokenHash = hashToken(rawRefreshToken);
  const stored = await RefreshToken.findOne({ tokenHash }).select('familyId appScope').lean();
  if (!stored) {
    return;
  }

  const storedScope = stored.appScope || 'legacy';
  if (storedScope !== appScope) {
    return;
  }

  await RefreshToken.updateMany(
    { familyId: stored.familyId, appScope: stored.appScope || 'legacy', revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
}

export async function getProfile(userId) {
  const user = await User.findById(userId);
  if (!user || !user.isActive) {
    throw new AppError('NOT_FOUND', 'User not found', 404);
  }
  return user.toSafeJSON();
}

export async function updateProfile(userId, updates) {
  const allowed = {};
  if (updates.name !== undefined) allowed.name = updates.name;
  if (updates.phone !== undefined) allowed.phone = updates.phone;

  const user = await User.findByIdAndUpdate(
    userId,
    { $set: allowed },
    { returnDocument: 'after', runValidators: true }
  );

  if (!user) {
    throw new AppError('NOT_FOUND', 'User not found', 404);
  }

  return user.toSafeJSON();
}

export async function changePassword(userId, { currentPassword, newPassword }) {
  // Verify current password and hash new password outside the transaction
  const user = await User.findById(userId).select('+passwordHash');
  if (!user || !user.isActive) {
    throw new AppError('NOT_FOUND', 'User not found', 404);
  }

  const matches = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!matches) {
    throw new AppError('INVALID_CREDENTIALS', 'Current password is incorrect', 401);
  }

  const reusesCurrentPassword = await bcrypt.compare(newPassword, user.passwordHash);
  if (reusesCurrentPassword) {
    throw new AppError(
      'PASSWORD_REUSE_NOT_ALLOWED',
      'New password must be different from your current password',
      400
    );
  }

  const env = getEnv();
  const newPasswordHash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS);

  const dbSession = await mongoose.startSession();
  try {
    await dbSession.withTransaction(async () => {
      const updatedUser = await User.findOneAndUpdate(
        { _id: userId, isActive: true },
        { $set: { passwordHash: newPasswordHash } },
        { returnDocument: 'after', session: dbSession }
      );

      if (!updatedUser) {
        throw new AppError('NOT_FOUND', 'User not found', 404);
      }

      // Revoke all active refresh tokens across every family for this user
      await RefreshToken.updateMany(
        { userId: updatedUser._id, revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { session: dbSession }
      );
    });
  } finally {
    await dbSession.endSession();
  }
}
