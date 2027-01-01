import { appConfig } from '../lib/config.js';
import { ApiError } from '../lib/errors.js';
import {
  clearAccessToken,
  getAccessToken,
  setAccessToken,
} from '../lib/tokenStore.js';

let sessionExpiredHandler = null;
let sessionRefreshedHandler = null;

export function setSessionExpiredHandler(handler) {
  sessionExpiredHandler = typeof handler === 'function' ? handler : null;
}

export function setSessionRefreshedHandler(handler) {
  sessionRefreshedHandler = typeof handler === 'function' ? handler : null;
}

function buildUrl(baseUrl, path, query) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${baseUrl}${normalizedPath}`);
  if (query && typeof query === 'object') {
    for (const [key, val] of Object.entries(query)) {
      if (val !== undefined && val !== null && val !== '') {
        url.searchParams.set(key, String(val));
      }
    }
  }
  return url.toString();
}

async function parseJsonSafely(response) {
  const contentType = response.headers?.get?.('content-type') || '';
  if (!contentType.includes('application/json')) {
    return null;
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Centralized REST API client aligned with the backend response envelope:
 * - Success: { success: true, data, pagination?, meta: { requestId } }
 * - Error:   { success: false, error: { code, message, details? }, meta: { requestId } }
 * - 204 No Content: returns null
 * - Sends `credentials: 'include'` so HttpOnly refresh cookie travels automatically
 * - Attaches in-memory Bearer access token (never localStorage)
 * - Coordinates a single-flight POST /auth/storefront/refresh on 401 and retries once
 */
export function createApiClient({
  baseUrl = appConfig.apiBaseUrl,
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  let activeRefreshState = null;

  function notifySessionExpiredOnce(state) {
    if (state?.notified) return;
    if (state) state.notified = true;
    if (sessionExpiredHandler) {
      try {
        sessionExpiredHandler();
      } catch {
        // Never let a UI handler error trigger a duplicate call or mask the original 401
      }
    }
  }

  function startRefresh() {
    if (activeRefreshState) {
      return activeRefreshState;
    }

    const state = { promise: null, notified: false };
    state.promise = (async () => {
      try {
        const res = await fetchImpl(buildUrl(baseUrl, '/auth/storefront/refresh'), {
          method: 'POST',
          credentials: 'include',
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'fetch',
          },
        });
        const payload = await parseJsonSafely(res);
        const requestId = payload?.meta?.requestId || res.headers?.get?.('x-request-id') || null;

        if (res.ok && payload?.success && payload?.data?.accessToken) {
          const nextToken = payload.data.accessToken;
          const user = payload.data.user ?? null;
          setAccessToken(nextToken);
          if (sessionRefreshedHandler) {
            try {
              sessionRefreshedHandler({ accessToken: nextToken, user });
            } catch {
              // Ignore listener errors so token rotation still succeeds cleanly
            }
          }
          return { status: 'authenticated', accessToken: nextToken, user, error: null };
        }

        const errObj = payload?.error || {};
        const error = new ApiError(errObj.message || `Request failed (${res.status})`, {
          status: res.status,
          code: errObj.code || `HTTP_${res.status}`,
          details: errObj.details,
          requestId,
        });
        if (res.status === 401) {
          return { status: 'unauthenticated', accessToken: null, user: null, error };
        }
        if (res.status >= 500) {
          return { status: 'server_error', accessToken: null, user: null, error };
        }
        // Non-401 4xx (e.g. 429 rate limit, 403 origin error) and unexpected payloads fail safely
        return { status: 'temporary_error', accessToken: null, user: null, error };
      } catch {
        return {
          status: 'network_error',
          accessToken: null,
          user: null,
          error: new ApiError('Network error while refreshing session', {
            code: 'NETWORK_ERROR',
            isNetworkError: true,
          }),
        };
      } finally {
        activeRefreshState = null;
      }
    })();

    activeRefreshState = state;
    return state;
  }

  async function refreshSession({ notifyOnFailure = false } = {}) {
    const state = startRefresh();
    const result = await state.promise;

    // Only definitive HTTP 401 authentication failures expire the session.
    // Network errors, HTTP 5xx, and unexpected non-401 responses preserve local auth state.
    if (result.status === 'unauthenticated') {
      clearAccessToken();
      if (notifyOnFailure) {
        notifySessionExpiredOnce(state);
      }
    }

    return result;
  }

  async function refreshAccessToken() {
    const result = await refreshSession({ notifyOnFailure: true });
    return result.status === 'authenticated' ? result.accessToken : null;
  }

  async function request(
    path,
    {
      method = 'GET',
      query = undefined,
      body = undefined,
      headers = {},
      signal = undefined,
      skipAuthRefresh = false,
      _retriedAfterRefresh = false,
    } = {}
  ) {
    const reqHeaders = {
      Accept: 'application/json',
      ...headers,
    };

    const token = getAccessToken();
    if (token && !reqHeaders.Authorization) {
      reqHeaders.Authorization = `Bearer ${token}`;
    }

    let serializedBody = undefined;
    if (body !== undefined) {
      if (body instanceof FormData) {
        serializedBody = body;
      } else {
        reqHeaders['Content-Type'] = 'application/json';
        serializedBody = JSON.stringify(body);
      }
    }

    let response;
    try {
      response = await fetchImpl(buildUrl(baseUrl, path, query), {
        method,
        credentials: 'include',
        headers: reqHeaders,
        body: serializedBody,
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new ApiError('Request cancelled', {
          code: 'REQUEST_ABORTED',
          isAborted: true,
        });
      }
      throw new ApiError('Network error while connecting to the store API', {
        code: 'NETWORK_ERROR',
        isNetworkError: true,
      });
    }

    if (response.status === 204) {
      return { data: null, pagination: null, requestId: response.headers?.get?.('x-request-id') || null };
    }

    const payload = await parseJsonSafely(response);
    const requestId = payload?.meta?.requestId || response.headers?.get?.('x-request-id') || null;

    if (
      response.status === 401 &&
      !skipAuthRefresh &&
      !_retriedAfterRefresh &&
      payload?.error?.code !== 'INVALID_CREDENTIALS' &&
      !path.startsWith('/auth/storefront/login') &&
      !path.startsWith('/auth/storefront/register') &&
      !path.startsWith('/auth/storefront/refresh') &&
      !path.startsWith('/auth/storefront/logout') &&
      !path.startsWith('/auth/login') &&
      !path.startsWith('/auth/register') &&
      !path.startsWith('/auth/refresh') &&
      !path.startsWith('/auth/logout')
    ) {
      const refreshResult = await refreshSession({ notifyOnFailure: true });
      if (refreshResult.status === 'authenticated') {
        const retryHeaders = { ...headers, Authorization: `Bearer ${refreshResult.accessToken}` };
        return request(path, {
          method,
          query,
          body,
          headers: retryHeaders,
          signal,
          skipAuthRefresh,
          _retriedAfterRefresh: true,
        });
      }
      // On temporary refresh failure, surface a temporary error rather than claiming sign-out
      if (refreshResult.status !== 'unauthenticated' && refreshResult.error) {
        throw refreshResult.error;
      }
    }

    if (!response.ok || payload?.success === false) {
      const errObj = payload?.error || {};
      throw new ApiError(errObj.message || `Request failed (${response.status})`, {
        status: response.status,
        code: errObj.code || `HTTP_${response.status}`,
        details: errObj.details,
        requestId,
      });
    }

    return {
      data: payload?.data ?? null,
      pagination: payload?.pagination ?? null,
      requestId,
    };
  }

  return {
    request,
    refreshSession,
    refreshAccessToken,
    get: (path, opts) => request(path, { ...opts, method: 'GET' }),
    post: (path, body, opts) => request(path, { ...opts, method: 'POST', body }),
    patch: (path, body, opts) => request(path, { ...opts, method: 'PATCH', body }),
    delete: (path, opts) => request(path, { ...opts, method: 'DELETE' }),
  };
}

export const apiClient = createApiClient();
