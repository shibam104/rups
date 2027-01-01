import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { CartProvider, useCart } from '../context/CartContext.jsx';
import * as cartService from '../features/cart/cartService.js';
import {
  GUEST_CART_STORAGE_KEY,
  loadGuestCart,
  saveGuestCart,
} from '../features/cart/guestCartStorage.js';

const V1 = '000000000000000000000001';
const V2 = '000000000000000000000002';

function makeHydrated(items, subtotalPaise = 0) {
  const itemCount = items.reduce((s, i) => s + i.quantity, 0);
  return { items, subtotalPaise, itemCount, cartVersion: 1 };
}

function wrapperWith(initialMode = 'guest') {
  return ({ children }) => <CartProvider initialMode={initialMode}>{children}</CartProvider>;
}

describe('CartContext — guest, authenticated, merge & stale guards (Milestone 4C)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('supports guest add/combine/update/remove/clear with localStorage persistence and stock/99 caps', async () => {
    vi.spyOn(cartService, 'hydrateGuestCartItems').mockImplementation(async (entries) =>
      makeHydrated(
        entries.map((e) => ({
          productId: 'p1',
          variantId: e.variantId,
          name: 'Lip Balm',
          slug: 'lip-balm',
          variantLabel: 'Berry',
          optionValues: { Shade: 'Berry' },
          imageUrl: null,
          unitPricePaise: 30000,
          quantity: e.quantity,
          lineTotalPaise: 30000 * e.quantity,
          availableQuantity: 5,
          isAvailable: true,
          inStock: e.quantity <= 5,
        })),
        entries.reduce((s, e) => s + 30000 * e.quantity, 0)
      )
    );

    const { result } = renderHook(() => useCart(), { wrapper: wrapperWith('guest') });
    expect(result.current.itemCount).toBe(0);

    await act(async () => {
      await result.current.addItem({ variantId: V1, quantity: 2, availableQuantity: 5 });
    });
    expect(result.current.itemCount).toBe(2);
    expect(result.current.subtotalPaise).toBe(60000);
    expect(loadGuestCart()).toEqual([{ variantId: V1, quantity: 2 }]);

    // Adding same variant combines quantity
    await act(async () => {
      await result.current.addItem({ variantId: V1, quantity: 2, availableQuantity: 5 });
    });
    expect(result.current.itemCount).toBe(4);
    expect(loadGuestCart()).toEqual([{ variantId: V1, quantity: 4 }]);

    // Exceeding available stock rejects without corrupting localStorage
    let stockError = null;
    await act(async () => {
      try {
        await result.current.addItem({ variantId: V1, quantity: 2, availableQuantity: 5 });
      } catch (err) {
        stockError = err;
      }
    });
    expect(stockError?.message).toMatch(/Only 5 unit/i);
    expect(loadGuestCart()).toEqual([{ variantId: V1, quantity: 4 }]);

    // Exceeding max 99 rejects
    let maxError = null;
    await act(async () => {
      try {
        await result.current.addItem({ variantId: V2, quantity: 100, availableQuantity: 200 });
      } catch (err) {
        maxError = err;
      }
    });
    expect(maxError?.message).toMatch(/99/);

    // Update, remove, clear
    await act(async () => {
      await result.current.updateQuantity(V1, 3);
    });
    expect(result.current.itemCount).toBe(3);

    await act(async () => {
      await result.current.removeItem(V1);
    });
    expect(result.current.itemCount).toBe(0);
    expect(window.localStorage.getItem(GUEST_CART_STORAGE_KEY)).toBeNull();

    await act(async () => {
      await result.current.addItem({ variantId: V2, quantity: 1, availableQuantity: 5 });
      await result.current.clearCart();
    });
    expect(result.current.itemCount).toBe(0);

    vi.restoreAllMocks();
  });

  it('syncs authenticated cart via API, preserves state on failure, and ignores stale fetch responses', async () => {
    let resolveSlowFetch;
    const slowFetch = new Promise((resolve) => {
      resolveSlowFetch = resolve;
    });
    vi.spyOn(cartService, 'fetchServerCart').mockReturnValueOnce(slowFetch);
    vi.spyOn(cartService, 'addServerCartItem').mockResolvedValueOnce({
      data: makeHydrated(
        [
          {
            productId: 'p1',
            variantId: V1,
            name: 'Server Serum',
            slug: 'server-serum',
            unitPricePaise: 99900,
            quantity: 1,
            lineTotalPaise: 99900,
            availableQuantity: 4,
            isAvailable: true,
            inStock: true,
          },
        ],
        99900
      ),
    });

    const { result } = renderHook(() => useCart(), { wrapper: wrapperWith('authenticated') });
    await act(async () => {
      await result.current.addItem({ variantId: V1, quantity: 1 });
    });
    expect(result.current.items[0].name).toBe('Server Serum');
    expect(result.current.subtotalPaise).toBe(99900);

    // Late stale initial fetch MUST NOT overwrite newer mutation result
    await act(async () => {
      resolveSlowFetch({ data: makeHydrated([], 0) });
    });
    expect(result.current.items[0].name).toBe('Server Serum');

    // Failed update keeps server state intact
    vi.spyOn(cartService, 'updateServerCartItem').mockRejectedValueOnce(new Error('Network down'));
    let updateError = null;
    await act(async () => {
      try {
        await result.current.updateQuantity(V1, 2);
      } catch (err) {
        updateError = err;
      }
    });
    expect(updateError?.message).toBe('Network down');
    expect(result.current.items[0].quantity).toBe(1);

    vi.restoreAllMocks();
  });

  it('merges guest cart once on auth activation, clears localStorage only on success, preserves it on failure, and resets cleanly to guest', async () => {
    saveGuestCart([{ variantId: V1, quantity: 2 }]);
    vi.spyOn(cartService, 'hydrateGuestCartItems').mockResolvedValue(makeHydrated([], 0));

    // 1. Failed merge preserves guest localStorage!
    const failMergeSpy = vi
      .spyOn(cartService, 'mergeServerCart')
      .mockRejectedValueOnce(new Error('Merge timeout'));
    const fetchSpy = vi
      .spyOn(cartService, 'fetchServerCart')
      .mockResolvedValueOnce({ data: makeHydrated([], 0) });

    const { result } = renderHook(() => useCart(), { wrapper: wrapperWith('guest') });
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.activateAuthenticatedSession('user-1');
    });
    expect(failMergeSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(loadGuestCart()).toEqual([{ variantId: V1, quantity: 2 }]);
    expect(result.current.mergeError).toMatch(/Could not merge/i);

    // 2. Concurrent successful merge calls hit POST /cart/merge only ONCE, clear guest storage, and refresh GET /cart
    // Clear prior spy call history (Vitest 4 reuses the same spy instance on repeat vi.spyOn)
    failMergeSpy.mockClear();
    const okMergeSpy = vi
      .spyOn(cartService, 'mergeServerCart')
      .mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, 15));
        return { data: makeHydrated([], 0) };
      });
    fetchSpy.mockResolvedValue({
      data: makeHydrated(
        [
          {
            productId: 'p1',
            variantId: V1,
            name: 'Merged Lipstick',
            slug: 'merged-lipstick',
            unitPricePaise: 50000,
            quantity: 2,
            lineTotalPaise: 100000,
            availableQuantity: 5,
            isAvailable: true,
            inStock: true,
          },
        ],
        100000
      ),
    });

    await act(async () => {
      await Promise.all([
        result.current.activateAuthenticatedSession('user-1'),
        result.current.activateAuthenticatedSession('user-1'),
      ]);
    });
    expect(okMergeSpy).toHaveBeenCalledTimes(1);
    expect(loadGuestCart()).toEqual([]);
    expect(result.current.items[0].name).toBe('Merged Lipstick');
    expect(result.current.mergeError).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Repeated call for same sessionKey is a no-op
    await act(async () => {
      await result.current.activateAuthenticatedSession('user-1');
    });
    expect(okMergeSpy).toHaveBeenCalledTimes(1);

    // Logout / session expiry resets back to guest mode
    await act(async () => {
      await result.current.resetToGuestMode();
    });
    expect(result.current.mode).toBe('guest');
    expect(result.current.itemCount).toBe(0);

    vi.restoreAllMocks();
  });
});
