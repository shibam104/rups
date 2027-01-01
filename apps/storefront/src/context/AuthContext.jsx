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
  changeCustomerPassword,
  fetchCurrentUser,
  loginCustomer,
  logoutCustomer,
  refreshCustomerSession,
  registerCustomer,
  updateCustomerProfile,
} from '../features/auth/authService.js';
import { useCart } from './CartContext.jsx';
import { useFeedback } from './FeedbackContext.jsx';

const AuthContext = createContext(null);

const NON_CUSTOMER_MESSAGE =
  'This account cannot sign in to the customer storefront. Please use a customer account.';

const DEFINITIVE_INVALID_SESSION_CODES = new Set([
  'REFRESH_TOKEN_REQUIRED',
  'INVALID_REFRESH_TOKEN',
  'REFRESH_TOKEN_REUSED',
  'REFRESH_TOKEN_EXPIRED',
  'AUTH_INVALID_USER',
]);

function isDefinitiveInvalidSessionError(err) {
  return Boolean(err?.status === 401 && DEFINITIVE_INVALID_SESSION_CODES.has(err?.code));
}

/**
 * Centralized customer authentication & session management.
 * - Access JWTs live strictly in memory via `tokenStore.js` (never localStorage/sessionStorage).
 * - Refresh tokens remain exclusively in the backend-managed HttpOnly cookie.
 * - Integrates with `CartContext` via `activateAuthenticatedSession(user.id)` and `resetToGuestMode()`.
 * - Staff/admin accounts are intentionally rejected from activating a customer storefront session.
 */
export function AuthProvider({ children, autoRestore = true }) {
  const [user, setUser] = useState(null);
  const [accessToken, setLocalAccessToken] = useState(() => getAccessToken());
  const [isInitializing, setIsInitializing] = useState(Boolean(autoRestore));
  const [sessionError, setSessionError] = useState(null);

  const { activateAuthenticatedSession, resetToGuestMode } = useCart();
  const { notify } = useFeedback();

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
    hadSessionRef.current = Boolean(user && user.role === 'customer');
  }, [user]);

  // Keep React accessToken in sync with the in-memory token store
  useEffect(() => {
    setLocalAccessToken(getAccessToken());
    return subscribeAccessToken((nextToken) => {
      if (mountedRef.current) {
        setLocalAccessToken(nextToken);
      }
    });
  }, []);

  const establishCustomerSession = useCallback(
    async (sessionData, { revokeOnNonCustomer = false } = {}) => {
      const nextUser = sessionData?.user;
      const nextToken = sessionData?.accessToken;

      if (!nextUser || !nextToken) {
        clearAccessToken();
        if (mountedRef.current) {
          setUser(null);
        }
        await resetToGuestMode();
        throw new ApiError('Unable to complete sign-in. Please try again.', {
          status: 500,
          code: 'INVALID_AUTH_RESPONSE',
        });
      }

      if (nextUser.role !== 'customer') {
        if (revokeOnNonCustomer) {
          try {
            await logoutCustomer();
          } catch {
            // Best-effort cleanup of cookie created by explicit storefront login attempt
          }
        }
        clearAccessToken();
        if (mountedRef.current) {
          setUser(null);
        }
        await resetToGuestMode();
        throw new ApiError(NON_CUSTOMER_MESSAGE, {
          status: 403,
          code: 'CUSTOMER_ONLY',
        });
      }

      setAccessToken(nextToken);
      hadSessionRef.current = true;
      if (mountedRef.current) {
        setUser(nextUser);
        setSessionError(null);
      }

      await activateAuthenticatedSession(nextUser.id);
      return nextUser;
    },
    [activateAuthenticatedSession, resetToGuestMode]
  );

  // Sync apiClient session refresh & expiration events with AuthContext + CartContext
  useEffect(() => {
    setSessionRefreshedHandler((payload) => {
      if (!mountedRef.current) return;
      if (payload?.user?.role === 'customer') {
        setUser(payload.user);
        setSessionError(null);
      }
    });

    setSessionExpiredHandler(() => {
      const shouldNotify = hadSessionRef.current && !loggingOutRef.current;
      hadSessionRef.current = false;
      if (mountedRef.current) {
        setUser(null);
      }
      void resetToGuestMode();
      if (shouldNotify) {
        notify('Your session has expired. Please sign in again.', { tone: 'warning' });
      }
    });

    return () => {
      setSessionRefreshedHandler(null);
      setSessionExpiredHandler(null);
    };
  }, [notify, resetToGuestMode]);

  const refreshSession = useCallback(async () => {
    const result = await refreshCustomerSession();

    if (result.status === 'authenticated') {
      if (result.user?.role !== 'customer') {
        // Silent restore must NOT revoke a potentially shared localhost staff cookie
        clearAccessToken();
        hadSessionRef.current = false;
        if (mountedRef.current) {
          setUser(null);
          setSessionError(null);
        }
        return result;
      }

      hadSessionRef.current = true;
      if (mountedRef.current) {
        setUser(result.user);
        setSessionError(null);
      }
      await activateAuthenticatedSession(result.user.id);
      return result;
    }

    if (result.status === 'unauthenticated') {
      const wasAuthenticated = hadSessionRef.current;
      hadSessionRef.current = false;
      if (mountedRef.current) {
        setUser(null);
        setSessionError(null);
      }
      if (wasAuthenticated) {
        await resetToGuestMode();
      }
      return result;
    }

    // Distinct handling for network / temporary server errors (do not pretend cookie is invalid)
    if (mountedRef.current) {
      setSessionError(
        result.status === 'network_error'
          ? 'Unable to verify your session right now due to a connection issue.'
          : 'Unable to verify your session right now. Please try again shortly.'
      );
    }
    return result;
  }, [activateAuthenticatedSession, resetToGuestMode]);

  // Initial session restoration via HttpOnly refresh cookie (guarded against StrictMode double-mount)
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

  const login = useCallback(
    async ({ email, password }) => {
      const res = await loginCustomer({ email, password });
      return establishCustomerSession(res.data, { revokeOnNonCustomer: true });
    },
    [establishCustomerSession]
  );

  const register = useCallback(
    async ({ name, email, phone, password }) => {
      const res = await registerCustomer({ name, email, phone, password });
      return establishCustomerSession(res.data, { revokeOnNonCustomer: true });
    },
    [establishCustomerSession]
  );

  const logout = useCallback(async () => {
    if (activeLogoutRef.current) {
      return activeLogoutRef.current;
    }

    const promise = (async () => {
      loggingOutRef.current = true;
      try {
        try {
          await logoutCustomer();
        } catch (err) {
          // If the backend definitively confirms the session is already invalid, proceed with cleanup
          if (!isDefinitiveInvalidSessionError(err)) {
            throw err;
          }
        }

        clearAccessToken();
        hadSessionRef.current = false;
        if (mountedRef.current) {
          setUser(null);
          setSessionError(null);
        }
        await resetToGuestMode();
        return { ok: true };
      } finally {
        loggingOutRef.current = false;
        activeLogoutRef.current = null;
      }
    })();

    activeLogoutRef.current = promise;
    return promise;
  }, [resetToGuestMode]);

  const fetchProfile = useCallback(async (signal = undefined) => {
    const res = await fetchCurrentUser(signal);
    if (res.data?.role === 'customer' && mountedRef.current) {
      setUser(res.data);
    }
    return res.data;
  }, []);

  const updateProfile = useCallback(async ({ name, phone }) => {
    const res = await updateCustomerProfile({ name, phone });
    if (res.data && mountedRef.current) {
      setUser(res.data);
    }
    return res.data;
  }, []);

  const changePassword = useCallback(
    async ({ currentPassword, newPassword }) => {
      loggingOutRef.current = true;
      try {
        const res = await changeCustomerPassword({ currentPassword, newPassword });
        // Backend revokes all refresh families & clears HttpOnly cookie on success
        clearAccessToken();
        hadSessionRef.current = false;
        if (mountedRef.current) {
          setUser(null);
          setSessionError(null);
        }
        await resetToGuestMode();
        notify('Password updated. Please sign in again.', { tone: 'success' });
        return res.data;
      } finally {
        loggingOutRef.current = false;
      }
    },
    [notify, resetToGuestMode]
  );

  const isAuthenticated = Boolean(user && user.role === 'customer' && accessToken);

  const value = useMemo(
    () => ({
      user: isAuthenticated ? user : null,
      accessToken: isAuthenticated ? accessToken : null,
      isAuthenticated,
      isInitializing,
      sessionError,
      login,
      register,
      logout,
      refreshSession,
      fetchProfile,
      updateProfile,
      changePassword,
    }),
    [
      user,
      accessToken,
      isAuthenticated,
      isInitializing,
      sessionError,
      login,
      register,
      logout,
      refreshSession,
      fetchProfile,
      updateProfile,
      changePassword,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
