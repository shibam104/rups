import jwt from 'jsonwebtoken';
import { getEnv } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { User } from '../modules/users/user.model.js';

export const authenticate = asyncHandler(async (req, _res, next) => {
  const authHeader = req.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AppError('AUTH_REQUIRED', 'Authentication token is required', 401);
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    throw new AppError('AUTH_REQUIRED', 'Authentication token is required', 401);
  }

  const env = getEnv();
  let payload;
  try {
    payload = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
    });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw new AppError('TOKEN_EXPIRED', 'Access token has expired', 401);
    }
    throw new AppError('INVALID_TOKEN', 'Invalid access token', 401);
  }

  if (payload.type !== 'access' || !payload.sub) {
    throw new AppError('INVALID_TOKEN', 'Invalid access token payload', 401);
  }

  const user = await User.findById(payload.sub).select('name email role isActive').lean();
  if (!user || !user.isActive) {
    throw new AppError('AUTH_INVALID_USER', 'Account is inactive or no longer exists', 401);
  }

  req.user = {
    id: user._id.toString(),
    role: user.role,
    name: user.name,
    email: user.email,
  };

  next();
});

/**
 * Allows anonymous guest access when no Authorization header is provided.
 * If an Authorization header IS provided, it must be valid (never silently falls back to guest).
 */
export const optionalAuthenticate = (req, res, next) => {
  const authHeader = req.get('authorization');
  if (!authHeader) {
    return next();
  }
  return authenticate(req, res, next);
};
