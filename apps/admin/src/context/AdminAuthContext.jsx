import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ApiError } from '../lib/errors.js';
import {
  clearAccessToken,
  getAccessToken,
  setAccessToken,
  subscribeAccessToken,
} from '../lib/tokenStore.js';
import {
  setSessionExpiredHandler,
  setSessionRefreshedHandler,
} from '../services/apiClient.js';
import {
  fetchCurrentUser,
  loginRequest,
  logoutRequest,
  refreshRequest,
} from '../features/auth/authService.js';
import { isAdminUser } from '../features/auth/roles.js';

const AdminAuthContext = createContext(null);

const UNAUTHORIZED_ROLE_MESSAGE =
  'Only store administrator and staff accounts can access this panel.';

const DEFINITIVE_INVALID_SESSION_CODES = new Set([
  'REFRESH_TOKEN_REQUIRED',
  'INVALID_REFRESH_TOKEN',
  'REFRESH_TOKEN_REUSED',
  'REFRESH_TOKEN_EXPIRED',
  'AUTH_INVALID_USER',
  'INVALID_TOKEN',
  'TOKEN_EXPIRED',
  'AUTH_REQUIRED',
]);

function isDefinitiveInvalidSessionError(err) {
  return Boolean(err?.status === 401 && DEFINITIVE_INVALID_SESSION_CODES.has(err?.code));
}

/**
 * Dedicated authentication context for `apps/admin`.
 * - Accepts strictly `admin` and `staff` accounts (`isAdminUser()`).
 * - Rejects `customer`, missing, malformed, or inactive accounts.
 * - Keeps access JWT strictly in memory; refresh token stays in HttpOnly cookie.
 * - Confirmed logout only: preserves session on temporary network/5xx errors.
 */
export function AdminAuthProvider({ children, autoRestore = true }) {
  const [user, setUser] = useState(null);
  const [accessToken, setLocalAccessToken] = useState(() => getAccessToken());
  const [isInitializing, setIsInitializing] = useState(Boolean(autoRestore));
  const [sessionError, setSessionError] = useState(null);
  const [accessDeniedMessage, setAccessDeniedMessage] = useState(null);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(null);

  const mountedRef = useRef(true);
  const restoreStartedRef = useRef(false);
  const hadSessionRef = useRef(false);
  const loggingOutRef = useRef(false);
  const activeLogoutRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    hadSessionRef.current = Boolean(user && isAdminUser(user));
  }, [user]);

  useEffect(() => {
    setLocalAccessToken(getAccessToken());
    return subscribeAccessToken((nextToken) => {
      if (mountedRef.current) {
        setLocalAccessToken(nextToken);
      }
    });
  }, []);

  useEffect(() => {
    setSessionRefreshedHandler((payload) => {
      if (!mountedRef.current) return;
      if (isAdminUser(payload?.user)) {
        setUser(payload.user);
        setSessionError(null);
      }
    });

    setSessionExpiredHandler(() => {
      const wasActive = hadSessionRef.current && !loggingOutRef.current;
      hadSessionRef.current = false;
      if (mountedRef.current) {
        setUser(null);
        if (wasActive) {
          setSessionExpiredNotice('Your session has expired. Please sign in again.');
        }
      }
    });

    return () => {
      setSessionRefreshedHandler(null);
      setSessionExpiredHandler(null);
    };
  }, []);

  const refreshSession = useCallback(async () => {
    const refreshResult = await refreshRequest();

    if (refreshResult.status === 'authenticated') {
      let profile;
      try {
        const meRes = await fetchCurrentUser();
        profile = meRes.data;
      } catch (err) {
        if (isDefinitiveInvalidSessionError(err)) {
          clearAccessToken();
          hadSessionRef.current = false;
          if (mountedRef.current) {
            setUser(null);
            setSessionError(null);
          }
          return { status: 'unauthenticated', accessToken: null, user: null, error: err };
        }
        // Temporary network/5xx error during /auth/me — preserve token and report error
        if (mountedRef.current) {
          setSessionError(
            err?.isNetworkError
              ? 'Unable to verify your session right now due to a connection issue.'
              : 'Unable to verify your session right now. Please try again shortly.'
          );
        }
        return {
          status: err?.isNetworkError ? 'network_error' : 'server_error',
          accessToken: refreshResult.accessToken,
          user: null,
          error: err,
        };
      }

      if (!isAdminUser(profile)) {
        // Silent restore must NOT revoke a potentially shared localhost storefront customer cookie
        clearAccessToken();
        hadSessionRef.current = false;
        if (mountedRef.current) {
          setUser(null);
          setSessionError(null);
          setAccessDeniedMessage(UNAUTHORIZED_ROLE_MESSAGE);
        }
        return { status: 'forbidden', accessToken: null, user: null, error: null };
      }

      hadSessionRef.current = true;
      if (mountedRef.current) {
        setUser(profile);
        setSessionError(null);
        setAccessDeniedMessage(null);
        setSessionExpiredNotice(null);
      }
      return { status: 'authenticated', accessToken: refreshResult.accessToken, user: profile, error: null };
    }

    if (refreshResult.status === 'unauthenticated') {
      hadSessionRef.current = false;
      if (mountedRef.current) {
        setUser(null);
        setSessionError(null);
      }
      return refreshResult;
    }

    // Network, 5xx, or unexpected non-401 error — preserve existing auth state
    if (mountedRef.current) {
      setSessionError(
        refreshResult.status === 'network_error'
          ? 'Unable to verify your session right now due to a connection issue.'
          : 'Unable to verify your session right now. Please try again shortly.'
      );
    }
    return refreshResult;
  }, []);

  // Guarded against React 18 StrictMode double-mount
  useEffect(() => {
    if (!autoRestore) {
      setIsInitializing(false);
      return;
    }
    if (restoreStartedRef.current) {
      return;
    }
    restoreStartedRef.current = true;

    (async () => {
      try {
        await refreshSession();
      } finally {
        if (mountedRef.current) {
          setIsInitializing(false);
        }
      }
    })();
  }, [autoRestore, refreshSession]);

  const login = useCallback(async ({ email, password }) => {
    const res = await loginRequest({ email, password });
    const nextUser = res.data?.user;
    const nextToken = res.data?.accessToken;

    if (!nextToken || !isAdminUser(nextUser)) {
      if (nextToken) {
        // Explicit login attempt created a cookie for a disallowed account; clean it up best-effort
        try {
          await logoutRequest();
        } catch {
          // Ignore cleanup errors
        }
      }
      clearAccessToken();
      hadSessionRef.current = false;
      if (mountedRef.current) {
        setUser(null);
        setAccessDeniedMessage(UNAUTHORIZED_ROLE_MESSAGE);
      }
      throw new ApiError(UNAUTHORIZED_ROLE_MESSAGE, {
        status: 403,
        code: 'ADMIN_PANEL_FORBIDDEN',
      });
    }

    setAccessToken(nextToken);
    hadSessionRef.current = true;
    if (mountedRef.current) {
      setUser(nextUser);
      setSessionError(null);
      setAccessDeniedMessage(null);
      setSessionExpiredNotice(null);
    }
    return nextUser;
  }, []);

  const logout = useCallback(async () => {
    if (activeLogoutRef.current) {
      return activeLogoutRef.current;
    }

    const promise = (async () => {
      loggingOutRef.current = true;
      try {
        try {
          await logoutRequest();
        } catch (err) {
          if (!isDefinitiveInvalidSessionError(err)) {
            throw err;
          }
        }

        clearAccessToken();
        hadSessionRef.current = false;
        if (mountedRef.current) {
          setUser(null);
          setSessionError(null);
          setAccessDeniedMessage(null);
          setSessionExpiredNotice(null);
        }
        return { ok: true };
      } finally {
        loggingOutRef.current = false;
        activeLogoutRef.current = null;
      }
    })();

    activeLogoutRef.current = promise;
    return promise;
  }, []);

  const isAuthenticated = Boolean(user && isAdminUser(user) && accessToken);

  const value = useMemo(
    () => ({
      user: isAuthenticated ? user : null,
      accessToken: isAuthenticated ? accessToken : null,
      isAuthenticated,
      isInitializing,
      sessionError,
      accessDeniedMessage,
      sessionExpiredNotice,
      login,
      logout,
      refreshSession,
    }),
    [
      user,
      accessToken,
      isAuthenticated,
      isInitializing,
      sessionError,
      accessDeniedMessage,
      sessionExpiredNotice,
      login,
      logout,
      refreshSession,
    ]
  );

  return <AdminAuthContext.Provider value={value}>{children}</AdminAuthContext.Provider>;
}

export function useAdminAuth() {
  const ctx = useContext(AdminAuthContext);
  if (!ctx) {
    throw new Error('useAdminAuth must be used within AdminAuthProvider');
  }
  return ctx;
}
