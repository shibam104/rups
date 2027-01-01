import { describe, expect, it, vi } from 'vitest';
import { createApiClient, setSessionExpiredHandler } from '../services/apiClient.js';
import { ApiError, getUserFriendlyErrorMessage } from '../lib/errors.js';
import { clearAccessToken, getAccessToken, setAccessToken } from '../lib/tokenStore.js';

function makeJsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (key) => {
        const lower = key.toLowerCase();
        if (lower === 'content-type') return 'application/json; charset=utf-8';
        return headers[lower] || null;
      },
    },
    json: async () => body,
  };
}

describe('apiClient (Milestone 4A)', () => {
  it('parses standard backend success envelope, attaches in-memory Bearer token, and never touches localStorage', async () => {
    setAccessToken('in-memory-jwt-123');
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeJsonResponse(200, {
        success: true,
        data: [{ id: '1' }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
        meta: { requestId: 'req_abc' },
      })
    );

    const client = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetchMock });
    const res = await client.get('/products', { query: { page: 1, empty: '' } });

    expect(res.data).toEqual([{ id: '1' }]);
    expect(res.pagination.total).toBe(1);
    expect(res.requestId).toBe('req_abc');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/products?page=1',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        headers: expect.objectContaining({ Authorization: 'Bearer in-memory-jwt-123' }),
      })
    );
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('performs single-flight POST /auth/storefront/refresh on concurrent 401 responses and retries once', async () => {
    setAccessToken('expired-jwt');
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (url, init) => {
      if (url.endsWith('/auth/storefront/refresh')) {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return makeJsonResponse(200, {
          success: true,
          data: { accessToken: 'fresh-jwt-456', user: { id: 'u1' } },
        });
      }
      if (init.headers.Authorization === 'Bearer expired-jwt') {
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'TOKEN_EXPIRED', message: 'Expired token' },
        });
      }
      return makeJsonResponse(200, {
        success: true,
        data: { ok: true, usedToken: init.headers.Authorization },
      });
    });

    const client = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetchMock });
    const [r1, r2] = await Promise.all([client.get('/auth/me'), client.get('/orders')]);

    expect(refreshCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/auth/storefront/refresh',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({ 'X-Requested-With': 'fetch' }),
      })
    );
    expect(getAccessToken()).toBe('fresh-jwt-456');
    expect(r1.data.usedToken).toBe('Bearer fresh-jwt-456');
    expect(r2.data.usedToken).toBe('Bearer fresh-jwt-456');
  });

  it('clears token and triggers sessionExpiredHandler when refresh fails', async () => {
    setAccessToken('expired-jwt');
    const onExpired = vi.fn();
    setSessionExpiredHandler(onExpired);

    const fetchMock = vi.fn(async (url) => {
      if (url.endsWith('/auth/storefront/refresh')) {
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'INVALID_REFRESH', message: 'Refresh expired' },
        });
      }
      return makeJsonResponse(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Please sign in' },
      });
    });

    const client = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetchMock });
    await expect(client.get('/auth/me')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });

    expect(getAccessToken()).toBeNull();
    expect(onExpired).toHaveBeenCalledTimes(1);
    setSessionExpiredHandler(null);
  });

  it('preserves token and does NOT expire session on temporary HTTP 500, 429, or network errors during refresh', async () => {
    // 1. Refresh returns HTTP 500
    setAccessToken('valid-or-stale-jwt-500');
    const onExpired500 = vi.fn();
    setSessionExpiredHandler(onExpired500);
    const fetch500 = vi.fn(async (url) => {
      if (url.endsWith('/auth/storefront/refresh')) {
        return makeJsonResponse(500, {
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Server error' },
        });
      }
      return makeJsonResponse(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Please sign in' },
      });
    });
    const client500 = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetch500 });
    await expect(client500.get('/auth/me')).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
    expect(getAccessToken()).toBe('valid-or-stale-jwt-500');
    expect(onExpired500).not.toHaveBeenCalled();

    // 2. Refresh returns non-401 4xx (e.g. 429 rate limit) -> fails safely without expiring session
    setAccessToken('jwt-429');
    const onExpired429 = vi.fn();
    setSessionExpiredHandler(onExpired429);
    const fetch429 = vi.fn(async (url) => {
      if (url.endsWith('/auth/storefront/refresh')) {
        return makeJsonResponse(429, {
          success: false,
          error: { code: 'RATE_LIMITED', message: 'Too many requests' },
        });
      }
      return makeJsonResponse(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
      });
    });
    const client429 = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetch429 });
    await expect(client429.get('/auth/me')).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
    });
    expect(getAccessToken()).toBe('jwt-429');
    expect(onExpired429).not.toHaveBeenCalled();

    // 3. Refresh throws a network exception while two requests share one single-flight refresh
    setAccessToken('jwt-net');
    const onExpiredNet = vi.fn();
    setSessionExpiredHandler(onExpiredNet);
    let refreshAttempts = 0;
    const fetchNet = vi.fn(async (url) => {
      if (url.endsWith('/auth/storefront/refresh')) {
        refreshAttempts += 1;
        await new Promise((r) => setTimeout(r, 15));
        throw new TypeError('Failed to fetch');
      }
      return makeJsonResponse(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Session expired' },
      });
    });
    const clientNet = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetchNet });
    const results = await Promise.allSettled([clientNet.get('/auth/me'), clientNet.get('/orders')]);

    expect(results[0].status).toBe('rejected');
    expect(results[1].status).toBe('rejected');
    expect(results[0].reason).toMatchObject({ isNetworkError: true, code: 'NETWORK_ERROR' });
    expect(results[1].reason).toMatchObject({ isNetworkError: true, code: 'NETWORK_ERROR' });
    expect(refreshAttempts).toBe(1);
    expect(getAccessToken()).toBe('jwt-net');
    expect(onExpiredNet).not.toHaveBeenCalled();
    setSessionExpiredHandler(null);
  });

  it('invokes a throwing sessionExpiredHandler only once on definitive HTTP 401 refresh failure and preserves the original 401 ApiError', async () => {
    setAccessToken('expired-jwt-throw');
    const onExpiredThrow = vi.fn(() => {
      throw new Error('handler boom');
    });
    setSessionExpiredHandler(onExpiredThrow);

    let refreshCalls = 0;
    const fetchMock = vi.fn(async (url) => {
      if (url.endsWith('/auth/storefront/refresh')) {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'REFRESH_TOKEN_EXPIRED', message: 'Refresh expired' },
        });
      }
      return makeJsonResponse(401, {
        success: false,
        error: { code: 'TOKEN_EXPIRED', message: 'Session expired' },
      });
    });

    const client = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetchMock });
    const settled = await Promise.allSettled([client.get('/auth/me'), client.get('/orders')]);

    expect(settled[0].status).toBe('rejected');
    expect(settled[1].status).toBe('rejected');
    expect(settled[0].reason).toMatchObject({
      status: 401,
      code: 'TOKEN_EXPIRED',
      message: 'Session expired',
    });
    expect(settled[1].reason).toMatchObject({
      status: 401,
      code: 'TOKEN_EXPIRED',
      message: 'Session expired',
    });
    expect(refreshCalls).toBe(1);
    expect(getAccessToken()).toBeNull();
    expect(onExpiredThrow).toHaveBeenCalledTimes(1);
    setSessionExpiredHandler(null);
  });

  it('handles 204 No Content, network errors, aborts, and structured API errors', async () => {
    clearAccessToken();
    const client204 = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async () => ({
        ok: true,
        status: 204,
        headers: { get: () => null },
      }),
    });
    expect((await client204.post('/auth/storefront/logout')).data).toBeNull();

    const netClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await expect(netClient.get('/products')).rejects.toMatchObject({
      isNetworkError: true,
      code: 'NETWORK_ERROR',
    });
    expect(
      getUserFriendlyErrorMessage(new ApiError('down', { isNetworkError: true }))
    ).toMatch(/Unable to reach/i);

    const abortClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
    });
    await expect(abortClient.get('/products')).rejects.toMatchObject({
      isAborted: true,
      code: 'REQUEST_ABORTED',
    });
  });

  it('retries at most once after refresh, skips refresh for /auth/refresh and INVALID_CREDENTIALS, and returns structured refreshSession results', async () => {
    // 1. Retry at most once when server keeps returning 401 after refresh
    setAccessToken('old-jwt');
    let refreshCalls = 0;
    let meCalls = 0;
    const retryOnceClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async (url) => {
        if (url.endsWith('/auth/storefront/refresh')) {
          refreshCalls += 1;
          return makeJsonResponse(200, {
            success: true,
            data: { accessToken: 'new-jwt', user: { id: 'u1', role: 'customer' } },
          });
        }
        meCalls += 1;
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Still rejected' },
        });
      },
    });
    await expect(retryOnceClient.get('/auth/me')).rejects.toMatchObject({ status: 401 });
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(2);

    // 2. /auth/refresh returning 401 does not recurse; INVALID_CREDENTIALS on change-password skips refresh
    let cpRefreshCalls = 0;
    const noLoopClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async (url) => {
        if (url.endsWith('/auth/storefront/refresh')) {
          cpRefreshCalls += 1;
          return makeJsonResponse(401, {
            success: false,
            error: { code: 'REFRESH_TOKEN_REQUIRED', message: 'Missing cookie' },
          });
        }
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'INVALID_CREDENTIALS', message: 'Current password is incorrect' },
        });
      },
    });
    await expect(noLoopClient.post('/auth/storefront/change-password', { currentPassword: 'bad', newPassword: 'newpassword123' })).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
    expect(cpRefreshCalls).toBe(0);
    await expect(noLoopClient.post('/auth/storefront/refresh')).rejects.toMatchObject({
      code: 'REFRESH_TOKEN_REQUIRED',
    });
    expect(cpRefreshCalls).toBe(1);

    // 3. refreshSession({ notifyOnFailure: false }) distinguishes network_error vs unauthenticated and deduplicates concurrent calls
    clearAccessToken();
    const onExpired = vi.fn();
    setSessionExpiredHandler(onExpired);
    let concurrentRefreshCalls = 0;
    const netRestoreClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async () => {
        concurrentRefreshCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        throw new TypeError('Failed to fetch');
      },
    });
    const [s1, s2] = await Promise.all([
      netRestoreClient.refreshSession({ notifyOnFailure: false }),
      netRestoreClient.refreshSession({ notifyOnFailure: false }),
    ]);
    expect(concurrentRefreshCalls).toBe(1);
    expect(s1.status).toBe('network_error');
    expect(s2.status).toBe('network_error');
    expect(onExpired).not.toHaveBeenCalled();

    const unauthClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async () =>
        makeJsonResponse(401, {
          success: false,
          error: { code: 'REFRESH_TOKEN_EXPIRED', message: 'Expired' },
        }),
    });
    expect((await unauthClient.refreshSession({ notifyOnFailure: false })).status).toBe(
      'unauthenticated'
    );
    expect(onExpired).not.toHaveBeenCalled();

    // Public request without auth continues working
    const pubClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async () => makeJsonResponse(200, { success: true, data: [{ slug: 'balm' }] }),
    });
    expect((await pubClient.get('/products', { skipAuthRefresh: true })).data).toEqual([
      { slug: 'balm' },
    ]);
    setSessionExpiredHandler(null);
  });

  it('sends X-Requested-With: fetch on storefront logout requests for CSRF defense', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ status: 204, ok: true, headers: { get: () => null } });
    const { logoutCustomer } = await import('../features/auth/authService.js');
    await logoutCustomer();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/auth\/storefront\/logout$/),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({ 'X-Requested-With': 'fetch' }),
      })
    );
    fetchSpy.mockRestore();
  });
});
