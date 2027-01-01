import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider, useCart } from '../context/CartContext.jsx';
import { AuthProvider, useAuth } from '../context/AuthContext.jsx';
import * as authService from '../features/auth/authService.js';
import * as cartService from '../features/cart/cartService.js';
import { loadGuestCart, saveGuestCart } from '../features/cart/guestCartStorage.js';
import { getAccessToken, setAccessToken } from '../lib/tokenStore.js';
import { ApiError, } from '../lib/errors.js';
import { apiClient } from '../services/apiClient.js';

const V1 = '000000000000000000000001';
const CUSTOMER = {
  id: 'cust-1',
  name: 'Asha Verma',
  email: 'asha@example.com',
  phone: '+919876543210',
  role: 'customer',
};

function makeWrapper({ autoRestore = true, strict = false } = {}) {
  return ({ children }) => {
    const inner = (
      <FeedbackProvider>
        <CartProvider>
          <AuthProvider autoRestore={autoRestore}>{children}</AuthProvider>
        </CartProvider>
      </FeedbackProvider>
    );
    return strict ? <StrictMode>{inner}</StrictMode> : inner;
  };
}

function makeCart(items = []) {
  return {
    items,
    subtotalPaise: items.reduce((s, i) => s + (i.lineTotalPaise || 0), 0),
    itemCount: items.reduce((s, i) => s + i.quantity, 0),
    cartVersion: 1,
  };
}

describe('AuthContext & CartContext lifecycle (Milestone 4D)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('restores customer session once (even under StrictMode), merges guest cart once, and keeps tokens in memory only', async () => {
    saveGuestCart([{ variantId: V1, quantity: 2 }]);
    vi.spyOn(cartService, 'hydrateGuestCartItems').mockResolvedValue(makeCart([]));

    const refreshSpy = vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('restored-jwt');
      return { status: 'authenticated', accessToken: 'restored-jwt', user: CUSTOMER, error: null };
    });
    const mergeSpy = vi.spyOn(cartService, 'mergeServerCart').mockResolvedValueOnce({ data: makeCart([]) });
    vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({
      data: makeCart([
        {
          productId: 'p1',
          variantId: V1,
          name: 'Lip Gloss',
          unitPricePaise: 40000,
          quantity: 2,
          lineTotalPaise: 80000,
          availableQuantity: 5,
          isAvailable: true,
          inStock: true,
        },
      ]),
    });

    const { result } = renderHook(() => ({ auth: useAuth(), cart: useCart() }), {
      wrapper: makeWrapper({ autoRestore: true, strict: true }),
    });

    await waitFor(() => expect(result.current.auth.isInitializing).toBe(false));
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(result.current.auth.isAuthenticated).toBe(true);
    expect(result.current.auth.user?.email).toBe('asha@example.com');
    expect(result.current.auth.accessToken).toBe('restored-jwt');
    expect(mergeSpy).toHaveBeenCalledTimes(1);
    expect(loadGuestCart()).toEqual([]);
    expect(result.current.cart.mode).toBe('authenticated');
    expect(result.current.cart.itemCount).toBe(2);

    // No tokens persisted in localStorage or sessionStorage
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('handles expired refresh silently as guest and distinguishes network error during restore', async () => {
    vi.spyOn(cartService, 'hydrateGuestCartItems').mockResolvedValue(makeCart([]));

    // Expired/missing refresh cookie -> guest, no sessionError
    vi.spyOn(authService, 'refreshCustomerSession').mockResolvedValueOnce({
      status: 'unauthenticated',
      accessToken: null,
      user: null,
      error: new ApiError('Missing cookie', { status: 401, code: 'REFRESH_TOKEN_REQUIRED' }),
    });
    const first = renderHook(() => useAuth(), { wrapper: makeWrapper({ autoRestore: true }) });
    await waitFor(() => expect(first.result.current.isInitializing).toBe(false));
    expect(first.result.current.isAuthenticated).toBe(false);
    expect(first.result.current.sessionError).toBeNull();
    first.unmount();

    // Network failure -> guest locally, distinct sessionError
    vi.spyOn(authService, 'refreshCustomerSession').mockResolvedValueOnce({
      status: 'network_error',
      accessToken: null,
      user: null,
      error: new ApiError('Network down', { code: 'NETWORK_ERROR', isNetworkError: true }),
    });
    const second = renderHook(() => useAuth(), { wrapper: makeWrapper({ autoRestore: true }) });
    await waitFor(() => expect(second.result.current.isInitializing).toBe(false));
    expect(second.result.current.isAuthenticated).toBe(false);
    expect(second.result.current.sessionError).toMatch(/connection issue/i);
  });

  it('rejects non-customer login with cleanup and ignores non-customer silent restore without calling logout', async () => {
    vi.spyOn(cartService, 'hydrateGuestCartItems').mockResolvedValue(makeCart([]));
    const logoutSpy = vi.spyOn(authService, 'logoutCustomer').mockResolvedValue({ data: null });

    // Silent restore returns staff user -> does NOT call logout, clears token, stays guest
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('staff-jwt');
      return {
        status: 'authenticated',
        accessToken: 'staff-jwt',
        user: { ...CUSTOMER, role: 'staff' },
        error: null,
      };
    });
    const { result } = renderHook(() => ({ auth: useAuth(), cart: useCart() }), {
      wrapper: makeWrapper({ autoRestore: true }),
    });
    await waitFor(() => expect(result.current.auth.isInitializing).toBe(false));
    expect(result.current.auth.isAuthenticated).toBe(false);
    expect(getAccessToken()).toBeNull();
    expect(logoutSpy).not.toHaveBeenCalled();
    expect(result.current.cart.mode).toBe('guest');

    // Explicit login with admin user -> rejects and cleans up cookie
    vi.spyOn(authService, 'loginCustomer').mockResolvedValueOnce({
      data: { user: { ...CUSTOMER, role: 'admin' }, accessToken: 'admin-jwt' },
    });
    let err = null;
    await act(async () => {
      try {
        await result.current.auth.login({ email: 'admin@shop.test', password: 'Password123' });
      } catch (caught) {
        err = caught;
      }
    });
    expect(err?.code).toBe('CUSTOMER_ONLY');
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
    expect(result.current.auth.isAuthenticated).toBe(false);
    expect(result.current.cart.mode).toBe('guest');
  });

  it('preserves guest cart on failed merge during login, and resets to guest on logout and session expiry', async () => {
    saveGuestCart([{ variantId: V1, quantity: 1 }]);
    vi.spyOn(cartService, 'hydrateGuestCartItems').mockResolvedValue(
      makeCart([
        {
          productId: 'p1',
          variantId: V1,
          name: 'Hydrated Tint',
          unitPricePaise: 50000,
          quantity: 1,
          lineTotalPaise: 50000,
          availableQuantity: 4,
          isAvailable: true,
          inStock: true,
        },
      ])
    );
    vi.spyOn(authService, 'loginCustomer').mockResolvedValueOnce({
      data: { user: CUSTOMER, accessToken: 'jwt-1' },
    });
    vi.spyOn(cartService, 'mergeServerCart').mockRejectedValueOnce(new Error('Merge failed'));
    vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({ data: makeCart([]) });
    const logoutSpy = vi.spyOn(authService, 'logoutCustomer').mockResolvedValue({ data: null });

    const { result } = renderHook(() => ({ auth: useAuth(), cart: useCart() }), {
      wrapper: makeWrapper({ autoRestore: false }),
    });

    await act(async () => {
      await result.current.auth.login({ email: CUSTOMER.email, password: 'Password123' });
    });

    expect(result.current.auth.isAuthenticated).toBe(true);
    expect(result.current.cart.mode).toBe('authenticated');
    expect(loadGuestCart()).toEqual([{ variantId: V1, quantity: 1 }]);
    expect(result.current.cart.mergeError).toMatch(/Could not merge/i);

    // Logout switches back to guest mode and preserves unmerged guest localStorage
    await act(async () => {
      await result.current.auth.logout();
    });
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(result.current.auth.isAuthenticated).toBe(false);
    expect(getAccessToken()).toBeNull();
    expect(result.current.cart.mode).toBe('guest');
    expect(loadGuestCart()).toEqual([{ variantId: V1, quantity: 1 }]);

    // Login again, then trigger definitive session expiry via apiClient 401 + failed refresh
    vi.spyOn(authService, 'loginCustomer').mockResolvedValueOnce({
      data: { user: CUSTOMER, accessToken: 'jwt-2' },
    });
    vi.spyOn(cartService, 'mergeServerCart').mockResolvedValueOnce({ data: makeCart([]) });
    await act(async () => {
      await result.current.auth.login({ email: CUSTOMER.email, password: 'Password123' });
    });
    expect(result.current.auth.isAuthenticated).toBe(true);
    expect(result.current.cart.mode).toBe('authenticated');

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 401,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => ({ success: false, error: { code: 'UNAUTHORIZED', message: 'Expired' } }),
    }));
    try {
      await act(async () => {
        try {
          await apiClient.get('/auth/me');
        } catch {
          // Expected 401
        }
      });
    } finally {
      globalThis.fetch = origFetch;
    }

    await waitFor(() => {
      expect(result.current.auth.isAuthenticated).toBe(false);
      expect(result.current.cart.mode).toBe('guest');
    });
  });

  it('preserves auth and cart on logout network/500 failure, succeeds on retry, and cleans up if session is already definitively invalid', async () => {
    vi.spyOn(cartService, 'hydrateGuestCartItems').mockResolvedValue(makeCart([]));
    vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({ data: makeCart([]) });
    vi.spyOn(authService, 'loginCustomer').mockResolvedValueOnce({
      data: { user: CUSTOMER, accessToken: 'jwt-keep' },
    });

    const { result } = renderHook(() => ({ auth: useAuth(), cart: useCart() }), {
      wrapper: makeWrapper({ autoRestore: false }),
    });

    await act(async () => {
      await result.current.auth.login({ email: CUSTOMER.email, password: 'Password123' });
    });
    expect(result.current.auth.isAuthenticated).toBe(true);
    expect(result.current.cart.mode).toBe('authenticated');

    // 1. Network error during logout preserves auth state and cart mode
    const logoutSpy = vi
      .spyOn(authService, 'logoutCustomer')
      .mockRejectedValueOnce(new ApiError('Network down', { code: 'NETWORK_ERROR', isNetworkError: true }))
      .mockRejectedValueOnce(new ApiError('Server error', { status: 500, code: 'INTERNAL_ERROR' }))
      .mockResolvedValueOnce({ data: null });

    let netErr = null;
    await act(async () => {
      try {
        await result.current.auth.logout();
      } catch (err) {
        netErr = err;
      }
    });
    expect(netErr?.isNetworkError).toBe(true);
    expect(result.current.auth.isAuthenticated).toBe(true);
    expect(getAccessToken()).toBe('jwt-keep');
    expect(result.current.cart.mode).toBe('authenticated');

    // 2. HTTP 500 during logout preserves auth state and cart mode
    let serverErr = null;
    await act(async () => {
      try {
        await result.current.auth.logout();
      } catch (err) {
        serverErr = err;
      }
    });
    expect(serverErr?.status).toBe(500);
    expect(result.current.auth.isAuthenticated).toBe(true);
    expect(getAccessToken()).toBe('jwt-keep');
    expect(result.current.cart.mode).toBe('authenticated');

    // 3. Subsequent successful logout clears auth and resets cart to guest
    await act(async () => {
      await result.current.auth.logout();
    });
    expect(logoutSpy).toHaveBeenCalledTimes(3);
    expect(result.current.auth.isAuthenticated).toBe(false);
    expect(getAccessToken()).toBeNull();
    expect(result.current.cart.mode).toBe('guest');

    // 4. Logout returning definitive 401 invalid session proceeds with local cleanup
    vi.spyOn(authService, 'loginCustomer').mockResolvedValueOnce({
      data: { user: CUSTOMER, accessToken: 'jwt-stale' },
    });
    await act(async () => {
      await result.current.auth.login({ email: CUSTOMER.email, password: 'Password123' });
    });
    logoutSpy.mockRejectedValueOnce(
      new ApiError('Refresh expired', { status: 401, code: 'REFRESH_TOKEN_EXPIRED' })
    );
    await act(async () => {
      await result.current.auth.logout();
    });
    expect(result.current.auth.isAuthenticated).toBe(false);
    expect(getAccessToken()).toBeNull();
    expect(result.current.cart.mode).toBe('guest');
  });
});
