import { getEnv } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as authService from './auth.service.js';

function resolveScopeConfig(scopeKey) {
  const env = getEnv();
  if (scopeKey === 'storefront') {
    return {
      appScope: 'storefront',
      cookieName: env.STOREFRONT_REFRESH_COOKIE_NAME,
      cookiePath: '/api/v1/auth/storefront',
      allowedRoles: ['customer'],
      allowedOrigins: [env.STOREFRONT_ORIGIN],
      cookieSecure: env.cookieSecure,
    };
  }
  if (scopeKey === 'admin') {
    return {
      appScope: 'admin',
      cookieName: env.ADMIN_REFRESH_COOKIE_NAME,
      cookiePath: '/api/v1/auth/admin',
      allowedRoles: ['staff', 'admin'],
      allowedOrigins: [env.ADMIN_ORIGIN],
      cookieSecure: env.cookieSecure,
    };
  }
  return {
    appScope: 'legacy',
    cookieName: env.REFRESH_COOKIE_NAME,
    cookiePath: '/api/v1/auth',
    allowedRoles: null,
    allowedOrigins: env.allowedOrigins,
    cookieSecure: env.cookieSecure,
  };
}

/**
 * Builds host-only refresh cookie options (deliberately no Domain attribute).
 * Subdomains under the same registrable domain remain same-site with SameSite=Lax.
 */
function getRefreshCookieOptions(scope, expiresAt = undefined) {
  return {
    httpOnly: true,
    secure: scope.cookieSecure,
    sameSite: 'lax',
    path: scope.cookiePath,
    ...(expiresAt ? { expires: expiresAt } : {}),
  };
}

function getRequestMeta(req) {
  return {
    userAgent: req.get('user-agent'),
    ipAddress: req.ip,
  };
}

const CSRF_HEADER_NAME = 'x-requested-with';
const CSRF_HEADER_VALUE = 'fetch';
const ALLOWED_FETCH_SITES = new Set(['same-origin', 'same-site']);

function assertAllowedOriginIfPresent(req, allowedOrigins) {
  const origin = req.get('origin');
  if (!origin) return;
  if (!allowedOrigins.includes(origin)) {
    throw new AppError('CORS_ORIGIN_DENIED', 'Origin is not allowed', 403);
  }
}

/**
 * Defense-in-depth CSRF check for HttpOnly refresh-cookie mutation endpoints
 * (`/refresh` and `/logout`), complementing SameSite=Lax and CORS:
 * - If `Sec-Fetch-Site` is present, it MUST be `same-origin` or `same-site`
 *   (`cross-site`, `none`, or arbitrary values return 403 CSRF_CHECK_FAILED).
 * - If `Origin` is present, it MUST exactly match the namespace's allowlisted
 *   origin (`403 CORS_ORIGIN_DENIED` otherwise).
 * - If `Origin` is absent, the request is NOT automatically exempted: it MUST
 *   include `X-Requested-With: fetch` (`403 CSRF_CHECK_FAILED` otherwise).
 */
function assertCsrfSafeForCookieMutation(req, allowedOrigins) {
  const fetchSiteRaw = req.get('sec-fetch-site');
  if (fetchSiteRaw !== undefined) {
    const fetchSite = String(fetchSiteRaw).trim().toLowerCase();
    if (!ALLOWED_FETCH_SITES.has(fetchSite)) {
      throw new AppError(
        'CSRF_CHECK_FAILED',
        'Cross-site request protection check failed',
        403
      );
    }
  }

  const origin = req.get('origin');
  if (origin !== undefined) {
    if (!allowedOrigins.includes(origin)) {
      throw new AppError('CORS_ORIGIN_DENIED', 'Origin is not allowed', 403);
    }
    return;
  }

  const requestedWith = req.get(CSRF_HEADER_NAME);
  if (
    typeof requestedWith !== 'string' ||
    requestedWith.trim().toLowerCase() !== CSRF_HEADER_VALUE
  ) {
    throw new AppError(
      'CSRF_CHECK_FAILED',
      'Missing required CSRF protection header or allowed Origin',
      403
    );
  }
}

export function createAuthController(scopeKey = 'legacy') {
  return {
    register: asyncHandler(async (req, res) => {
      const scope = resolveScopeConfig(scopeKey);
      assertAllowedOriginIfPresent(req, scope.allowedOrigins);
      const session = await authService.register(req.body, getRequestMeta(req), {
        appScope: scope.appScope,
      });
      res.cookie(
        scope.cookieName,
        session.refreshToken,
        getRefreshCookieOptions(scope, session.refreshExpiresAt)
      );

      return sendSuccess(res, { user: session.user, accessToken: session.accessToken }, 201);
    }),

    login: asyncHandler(async (req, res) => {
      const scope = resolveScopeConfig(scopeKey);
      assertAllowedOriginIfPresent(req, scope.allowedOrigins);
      const session = await authService.login(req.body, getRequestMeta(req), {
        appScope: scope.appScope,
        allowedRoles: scope.allowedRoles,
      });
      res.cookie(
        scope.cookieName,
        session.refreshToken,
        getRefreshCookieOptions(scope, session.refreshExpiresAt)
      );

      return sendSuccess(res, {
        user: session.user,
        accessToken: session.accessToken,
      });
    }),

    refresh: asyncHandler(async (req, res) => {
      const scope = resolveScopeConfig(scopeKey);
      assertCsrfSafeForCookieMutation(req, scope.allowedOrigins);
      const rawToken = req.cookies?.[scope.cookieName];
      const session = await authService.refresh(rawToken, getRequestMeta(req), {
        appScope: scope.appScope,
        allowedRoles: scope.allowedRoles,
      });
      res.cookie(
        scope.cookieName,
        session.refreshToken,
        getRefreshCookieOptions(scope, session.refreshExpiresAt)
      );

      return sendSuccess(res, {
        user: session.user,
        accessToken: session.accessToken,
      });
    }),

    logout: asyncHandler(async (req, res) => {
      const scope = resolveScopeConfig(scopeKey);
      assertCsrfSafeForCookieMutation(req, scope.allowedOrigins);
      const rawToken = req.cookies?.[scope.cookieName];
      await authService.logout(rawToken, { appScope: scope.appScope });
      res.clearCookie(scope.cookieName, getRefreshCookieOptions(scope));

      return res.status(204).send();
    }),

    getMe: asyncHandler(async (req, res) => {
      const profile = await authService.getProfile(req.user.id);
      return sendSuccess(res, profile);
    }),

    updateMe: asyncHandler(async (req, res) => {
      const profile = await authService.updateProfile(req.user.id, req.body);
      return sendSuccess(res, profile);
    }),

    changePassword: asyncHandler(async (req, res) => {
      const scope = resolveScopeConfig(scopeKey);
      await authService.changePassword(req.user.id, req.body);
      res.clearCookie(scope.cookieName, getRefreshCookieOptions(scope));

      return sendSuccess(res, { message: 'Password updated successfully. Please log in again.' });
    }),
  };
}

const legacyController = createAuthController('legacy');
export const register = legacyController.register;
export const login = legacyController.login;
export const refresh = legacyController.refresh;
export const logout = legacyController.logout;
export const getMe = legacyController.getMe;
export const updateMe = legacyController.updateMe;
export const changePassword = legacyController.changePassword;
