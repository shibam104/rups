import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, setSessionExpiredHandler } from '../services/apiClient.js';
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

describe('Admin apiClient (Phase 5A)', () => {
  afterEach(() => {
    setSessionExpiredHandler(null);
    clearAccessToken();
  });

  it('includes credentials, attaches in-memory Bearer token, and never touches browser storage', async () => {
    setAccessToken('admin-memory-jwt');
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeJsonResponse(200, {
        success: true,
        data: { id: 'a1', role: 'admin' },
        meta: { requestId: 'req_1' },
      })
    );

    const client = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetchMock });
    const res = await client.get('/auth/me');

    expect(res.data.role).toBe('admin');
    expect(res.requestId).toBe('req_1');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/auth/me',
      expect.objectContaining({
        credentials: 'include',
        headers: expect.objectContaining({ Authorization: 'Bearer admin-memory-jwt' }),
      })
    );
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('refreshes once across concurrent 401 responses and retries each original request only once', async () => {
    setAccessToken('expired-admin-jwt');
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (url, init) => {
      if (url.endsWith('/auth/admin/refresh')) {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return makeJsonResponse(200, {
          success: true,
          data: { accessToken: 'fresh-admin-jwt', user: { id: 'a1', role: 'admin' } },
        });
      }
      if (init.headers.Authorization === 'Bearer expired-admin-jwt') {
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'TOKEN_EXPIRED', message: 'Expired' },
        });
      }
      return makeJsonResponse(200, { success: true, data: { token: init.headers.Authorization } });
    });

    const client = createApiClient({ baseUrl: 'http://localhost:5000/api/v1', fetchImpl: fetchMock });
    const [r1, r2] = await Promise.all([client.get('/auth/me'), client.get('/admin/orders')]);
    expect(refreshCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/auth/admin/refresh',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({ 'X-Requested-With': 'fetch' }),
      })
    );
    expect(r1.data.token).toBe('Bearer fresh-admin-jwt');
    expect(r2.data.token).toBe('Bearer fresh-admin-jwt');

    // Retry at most once when refreshed token is still rejected
    let meAttempts = 0;
    let retryRefreshCalls = 0;
    const clientOnce = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async (url) => {
        if (url.endsWith('/auth/admin/refresh')) {
          retryRefreshCalls += 1;
          return makeJsonResponse(200, {
            success: true,
            data: { accessToken: 'still-rejected', user: { id: 'a1', role: 'admin' } },
          });
        }
        meAttempts += 1;
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Rejected' },
        });
      },
    });
    await expect(clientOnce.get('/auth/me')).rejects.toMatchObject({ status: 401 });
    expect(retryRefreshCalls).toBe(1);
    expect(meAttempts).toBe(2);
  });

  it('expires session only on definitive HTTP 401 refresh failure and preserves token on network/5xx errors', async () => {
    const onExpired = vi.fn();
    setSessionExpiredHandler(onExpired);

    // 1. Network error preserves existing token and does not expire session
    setAccessToken('jwt-keep-net');
    const netClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async (url) => {
        if (url.endsWith('/auth/admin/refresh')) throw new TypeError('Failed to fetch');
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'TOKEN_EXPIRED', message: 'Expired' },
        });
      },
    });
    await expect(netClient.get('/admin/orders')).rejects.toMatchObject({
      isNetworkError: true,
      code: 'NETWORK_ERROR',
    });
    expect(getAccessToken()).toBe('jwt-keep-net');
    expect(onExpired).not.toHaveBeenCalled();

    // 2. HTTP 500 preserves existing token and does not expire session
    setAccessToken('jwt-keep-500');
    const err500Client = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async (url) => {
        if (url.endsWith('/auth/admin/refresh')) {
          return makeJsonResponse(500, {
            success: false,
            error: { code: 'INTERNAL_ERROR', message: 'Server error' },
          });
        }
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'TOKEN_EXPIRED', message: 'Expired' },
        });
      },
    });
    await expect(err500Client.get('/admin/orders')).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
    expect(getAccessToken()).toBe('jwt-keep-500');
    expect(onExpired).not.toHaveBeenCalled();

    // 3. Definitive HTTP 401 clears token and notifies handler once across concurrent calls
    setAccessToken('jwt-expired-401');
    let refreshCount = 0;
    const unauthClient = createApiClient({
      baseUrl: 'http://localhost:5000/api/v1',
      fetchImpl: async (url) => {
        if (url.endsWith('/auth/admin/refresh')) {
          refreshCount += 1;
          await new Promise((r) => setTimeout(r, 10));
          return makeJsonResponse(401, {
            success: false,
            error: { code: 'REFRESH_TOKEN_EXPIRED', message: 'Expired' },
          });
        }
        return makeJsonResponse(401, {
          success: false,
          error: { code: 'TOKEN_EXPIRED', message: 'Expired' },
        });
      },
    });
    const settled = await Promise.allSettled([
      unauthClient.get('/admin/orders'),
      unauthClient.get('/admin/products'),
    ]);
    expect(settled[0].status).toBe('rejected');
    expect(settled[1].status).toBe('rejected');
    expect(refreshCount).toBe(1);
    expect(getAccessToken()).toBeNull();
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it('sends X-Requested-With: fetch on admin logout requests for CSRF defense', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ status: 204, ok: true, headers: { get: () => null } });
    const { logoutRequest } = await import('../features/auth/authService.js');
    await logoutRequest();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/auth\/admin\/logout$/),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({ 'X-Requested-With': 'fetch' }),
      })
    );
    fetchSpy.mockRestore();
  });
});
