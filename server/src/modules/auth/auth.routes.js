import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireCustomer, requireStaffOrAdmin } from '../../middleware/rbac.js';
import { authRateLimiter } from '../../middleware/rateLimit.js';
import { validate } from '../../middleware/validate.js';
import { createAuthController } from './auth.controller.js';
import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  updateProfileSchema,
} from './auth.validation.js';

function createAuthRouter(scopeKey, { allowRegister = true, roleMiddleware = null } = {}) {
  const router = Router();
  const controller = createAuthController(scopeKey);
  const loginLimit = authRateLimiter('login', { scopeKey });
  const registerLimit = authRateLimiter('register', { scopeKey });
  const refreshLimit = authRateLimiter('refresh', { scopeKey });
  const logoutLimit = authRateLimiter('logout', { scopeKey });
  const passwordChangeLimit = authRateLimiter('passwordChange', {
    scopeKey,
    keyByUserAndIp: true,
  });
  const protectedAuth = roleMiddleware ? [authenticate, roleMiddleware] : [authenticate];

  if (allowRegister) {
    router.post('/register', registerLimit, validate(registerSchema), controller.register);
  }
  router.post('/login', loginLimit, validate(loginSchema), controller.login);
  router.post('/refresh', refreshLimit, controller.refresh);
  router.post('/logout', logoutLimit, controller.logout);

  router.get('/me', ...protectedAuth, controller.getMe);
  router.patch('/me', ...protectedAuth, validate(updateProfileSchema), controller.updateMe);
  router.post(
    '/change-password',
    ...protectedAuth,
    passwordChangeLimit,
    validate(changePasswordSchema),
    controller.changePassword
  );

  return router;
}

export const storefrontAuthRoutes = createAuthRouter('storefront', {
  allowRegister: true,
  roleMiddleware: requireCustomer,
});
export const adminAuthRoutes = createAuthRouter('admin', {
  allowRegister: false,
  roleMiddleware: requireStaffOrAdmin,
});
export const legacyAuthRoutes = createAuthRouter('legacy', {
  allowRegister: true,
  roleMiddleware: null,
});

export default legacyAuthRoutes;
