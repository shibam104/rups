import { AppError } from '../utils/AppError.js';

export function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError('AUTH_REQUIRED', 'Authentication is required', 401));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AppError('FORBIDDEN', 'You do not have permission to perform this action', 403)
      );
    }
    return next();
  };
}

// Explicit role helpers aligned with docs/API_DESIGN.md & docs/SECURITY_REQUIREMENTS.md
export const requireCustomer = requireRole('customer');
export const requireStaffOrAdmin = requireRole('staff', 'admin');
export const requireAdmin = requireRole('admin');

/**
 * Object-level authorization check ensuring the authenticated user owns the target resource.
 * Defaults to strict self-ownership (even staff/admin cannot impersonate a customer unless allowAdmin is explicitly passed).
 */
export function requireOwnership(getOwnerId, options = { allowAdmin: false }) {
  return async (req, _res, next) => {
    try {
      if (!req.user) {
        return next(new AppError('AUTH_REQUIRED', 'Authentication is required', 401));
      }
      if (options.allowAdmin && req.user.role === 'admin') {
        return next();
      }
      const ownerId = await getOwnerId(req);
      if (!ownerId || ownerId.toString() !== req.user.id) {
        return next(
          new AppError('FORBIDDEN', 'You do not have permission to access this resource', 403)
        );
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
