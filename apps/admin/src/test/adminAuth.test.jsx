import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AdminAuthProvider, useAdminAuth } from '../context/AdminAuthContext.jsx';
import * as authService from '../features/auth/authService.js';
import { getAccessToken, setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';

const ADMIN_USER = {
  id: 'admin-1',
  name: 'Priya Admin',
  email: 'admin@shop.test',
  role: 'admin',
  isActive: true,
};
const STAFF_USER = {
  id: 'staff-1',
  name: 'Riya Staff',
  email: 'staff@shop.test',
  role: 'staff',
  isActive: true,
};
const CUSTOMER_USER = {
  id: 'cust-1',
  name: 'Customer Shopper',
  email: 'cust@shop.test',
  role: 'customer',
  isActive: true,
};

function makeWrapper({ autoRestore = true, strict = false } = {}) {
  return ({ children }) => {
    const inner = <AdminAuthProvider autoRestore={autoRestore}>{children}</AdminAuthProvider>;
    return strict ? <StrictMode>{inner}</StrictMode> : inner;
  };
}

describe('AdminAuthContext — roles, restoration, and confirmed logout (Phase 5A)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows ADMIN and STAFF login, rejects CUSTOMER/missing-role login with cleanup, and stores tokens in memory only', async () => {
    const logoutSpy = vi.spyOn(authService, 'logoutRequest').mockResolvedValue({ data: null });
    const { result } = renderHook(() => useAdminAuth(), {
      wrapper: makeWrapper({ autoRestore: false }),
    });

    // 1. CUSTOMER rejected + cookie cleaned up
    vi.spyOn(authService, 'loginRequest').mockResolvedValueOnce({
      data: { user: CUSTOMER_USER, accessToken: 'cust-jwt' },
    });
    let custErr = null;
    await act(async () => {
      try {
        await result.current.login({ email: CUSTOMER_USER.email, password: 'Password123' });
      } catch (err) {
        custErr = err;
      }
    });
    expect(custErr?.code).toBe('ADMIN_PANEL_FORBIDDEN');
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);

    // 2. Missing/invalid role rejected
    vi.spyOn(authService, 'loginRequest').mockResolvedValueOnce({
      data: { user: { id: 'x1', name: 'No Role', email: 'x@shop.test' }, accessToken: 'x-jwt' },
    });
    let noRoleErr = null;
    await act(async () => {
      try {
        await result.current.login({ email: 'x@shop.test', password: 'Password123' });
      } catch (err) {
        noRoleErr = err;
      }
    });
    expect(noRoleErr?.code).toBe('ADMIN_PANEL_FORBIDDEN');
    expect(result.current.isAuthenticated).toBe(false);

    // 3. STAFF allowed
    vi.spyOn(authService, 'loginRequest').mockResolvedValueOnce({
      data: { user: STAFF_USER, accessToken: 'staff-jwt' },
    });
    await act(async () => {
      await result.current.login({ email: STAFF_USER.email, password: 'Password123' });
    });
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.user?.role).toBe('staff');
    expect(result.current.accessToken).toBe('staff-jwt');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // 4. ADMIN allowed
    vi.spyOn(authService, 'loginRequest').mockResolvedValueOnce({
      data: { user: ADMIN_USER, accessToken: 'admin-jwt' },
    });
    await act(async () => {
      await result.current.login({ email: ADMIN_USER.email, password: 'Password123' });
    });
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.user?.role).toBe('admin');
  });

  it('restores session via refresh + /auth/me once under StrictMode, rejects customer restore silently, and handles expired/temporary errors distinctly', async () => {
    const logoutSpy = vi.spyOn(authService, 'logoutRequest').mockResolvedValue({ data: null });
    const refreshSpy = vi.spyOn(authService, 'refreshRequest').mockImplementationOnce(async () => {
      setAccessToken('restored-admin-jwt');
      return { status: 'authenticated', accessToken: 'restored-admin-jwt', user: ADMIN_USER, error: null };
    });
    const meSpy = vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValueOnce({
      data: ADMIN_USER,
    });

    const first = renderHook(() => useAdminAuth(), {
      wrapper: makeWrapper({ autoRestore: true, strict: true }),
    });
    await waitFor(() => expect(first.result.current.isInitializing).toBe(false));
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(meSpy).toHaveBeenCalledTimes(1);
    expect(first.result.current.isAuthenticated).toBe(true);
    expect(first.result.current.user?.email).toBe('admin@shop.test');
    first.unmount();

    // Customer restore rejected without revoking shared localhost cookie
    refreshSpy.mockImplementationOnce(async () => {
      setAccessToken('restored-cust-jwt');
      return { status: 'authenticated', accessToken: 'restored-cust-jwt', user: CUSTOMER_USER, error: null };
    });
    meSpy.mockResolvedValueOnce({ data: CUSTOMER_USER });
    const cust = renderHook(() => useAdminAuth(), { wrapper: makeWrapper({ autoRestore: true }) });
    await waitFor(() => expect(cust.result.current.isInitializing).toBe(false));
    expect(cust.result.current.isAuthenticated).toBe(false);
    expect(getAccessToken()).toBeNull();
    expect(logoutSpy).not.toHaveBeenCalled();
    expect(cust.result.current.accessDeniedMessage).toMatch(/administrator and staff/i);
    cust.unmount();

    // Expired refresh -> unauthenticated, no sessionError
    refreshSpy.mockResolvedValueOnce({
      status: 'unauthenticated',
      accessToken: null,
      user: null,
      error: new ApiError('Expired', { status: 401, code: 'REFRESH_TOKEN_EXPIRED' }),
    });
    const expired = renderHook(() => useAdminAuth(), { wrapper: makeWrapper({ autoRestore: true }) });
    await waitFor(() => expect(expired.result.current.isInitializing).toBe(false));
    expect(expired.result.current.isAuthenticated).toBe(false);
    expect(expired.result.current.sessionError).toBeNull();
    expired.unmount();

    // Temporary network/5xx error preserves existing in-memory token and sets sessionError
    setAccessToken('still-present-jwt');
    refreshSpy.mockResolvedValueOnce({
      status: 'network_error',
      accessToken: null,
      user: null,
      error: new ApiError('Network down', { code: 'NETWORK_ERROR', isNetworkError: true }),
    });
    const net = renderHook(() => useAdminAuth(), { wrapper: makeWrapper({ autoRestore: true }) });
    await waitFor(() => expect(net.result.current.isInitializing).toBe(false));
    expect(getAccessToken()).toBe('still-present-jwt');
    expect(net.result.current.sessionError).toMatch(/connection issue/i);
  });

  it('preserves session on failed logout, blocks concurrent logout requests, and clears on confirmed logout', async () => {
    vi.spyOn(authService, 'loginRequest').mockResolvedValueOnce({
      data: { user: ADMIN_USER, accessToken: 'admin-jwt' },
    });
    const { result } = renderHook(() => useAdminAuth(), {
      wrapper: makeWrapper({ autoRestore: false }),
    });

    await act(async () => {
      await result.current.login({ email: ADMIN_USER.email, password: 'Password123' });
    });
    expect(result.current.isAuthenticated).toBe(true);

    let rejectLogout;
    const logoutSpy = vi
      .spyOn(authService, 'logoutRequest')
      .mockImplementationOnce(
        () =>
          new Promise((_res, rej) => {
            rejectLogout = rej;
          })
      )
      .mockResolvedValueOnce({ data: null });

    let p1;
    let p2;
    await act(async () => {
      p1 = result.current.logout();
      p2 = result.current.logout();
      expect(logoutSpy).toHaveBeenCalledTimes(1); // concurrent duplicate prevented
      rejectLogout(new ApiError('Server error', { status: 500, code: 'INTERNAL_ERROR' }));
      await expect(p1).rejects.toMatchObject({ status: 500 });
      await expect(p2).rejects.toMatchObject({ status: 500 });
    });
    expect(result.current.isAuthenticated).toBe(true);
    expect(getAccessToken()).toBe('admin-jwt');

    await act(async () => {
      await result.current.logout();
    });
    expect(logoutSpy).toHaveBeenCalledTimes(2);
    expect(result.current.isAuthenticated).toBe(false);
    expect(getAccessToken()).toBeNull();
  });
});
