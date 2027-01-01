import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import {
  MAX_CART_ITEMS,
  MAX_CART_QTY,
  clearGuestCart,
  loadGuestCart,
  saveGuestCart,
} from '../features/cart/guestCartStorage.js';
import {
  addServerCartItem,
  clearServerCart,
  fetchServerCart,
  hydrateGuestCartItems,
  mergeServerCart,
  removeServerCartItem,
  updateServerCartItem,
} from '../features/cart/cartService.js';

const CartContext = createContext(null);

const EMPTY_CART = Object.freeze({
  items: [],
  subtotalPaise: 0,
  itemCount: 0,
  cartVersion: 0,
});

function summarizeGuestItemsOnly(guestItems) {
  const itemCount = guestItems.reduce((sum, i) => sum + i.quantity, 0);
  return {
    items: guestItems.map((i) => ({
      productId: null,
      variantId: i.variantId,
      sku: null,
      name: 'Product',
      slug: null,
      variantLabel: null,
      optionValues: {},
      imageUrl: null,
      unitPricePaise: null,
      quantity: i.quantity,
      lineTotalPaise: null,
      availableQuantity: 0,
      isAvailable: true,
      inStock: true,
    })),
    subtotalPaise: 0,
    itemCount,
    cartVersion: 0,
  };
}

/**
 * Centralized cart state supporting both guest mode (localStorage with ONLY
 * `{ variantId, quantity }`) and server-synced authenticated mode.
 *
 * Milestone 4D integration contract:
 * - Call `activateAuthenticatedSession(sessionKey)` after login/register/restore succeeds
 *   (only for `role === 'customer'`). Merges guest items ONCE via POST /cart/merge,
 *   clears guest localStorage ONLY on success, preserves guest items on failure, and
 *   refreshes GET /cart afterward.
 * - Call `resetToGuestMode()` on logout or session expiration.
 */
export function CartProvider({ children, initialMode = 'guest' }) {
  const [mode, setMode] = useState(initialMode);
  const [cart, setCart] = useState(EMPTY_CART);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [mergeError, setMergeError] = useState(null);
  const [mutatingVariants, setMutatingVariants] = useState(() => new Set());
  const [clearing, setClearing] = useState(false);

  const reqSeqRef = useRef(0);
  const abortRef = useRef(null);
  const activeMergeRef = useRef(null);
  const mergedSessionRef = useRef(null);
  const modeRef = useRef(mode);
  const mutatingRef = useRef(new Set());
  const clearingRef = useRef(false);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const setVariantMutating = useCallback((variantId, active) => {
    if (active) mutatingRef.current.add(variantId);
    else mutatingRef.current.delete(variantId);
    setMutatingVariants(new Set(mutatingRef.current));
  }, []);

  const refreshCart = useCallback(async ({ targetMode = modeRef.current } = {}) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = reqSeqRef.current + 1;
    reqSeqRef.current = seq;

    if (targetMode === 'guest') {
      const guestItems = loadGuestCart();
      if (guestItems.length === 0) {
        setCart(EMPTY_CART);
        setLoading(false);
        setError(null);
        return EMPTY_CART;
      }

      setLoading(true);
      setError(null);
      try {
        const hydrated = await hydrateGuestCartItems(guestItems, controller.signal);
        if (reqSeqRef.current !== seq || controller.signal.aborted) return null;
        setCart(hydrated);
        setLoading(false);
        return hydrated;
      } catch (err) {
        if (reqSeqRef.current !== seq || controller.signal.aborted || err?.isAborted) return null;
        // Preserve item count from sanitized guest list while surfacing hydration error
        setCart(summarizeGuestItemsOnly(guestItems));
        setLoading(false);
        setError(getUserFriendlyErrorMessage(err, 'Unable to load current prices and stock.'));
        return null;
      }
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetchServerCart(controller.signal);
      if (reqSeqRef.current !== seq || controller.signal.aborted) return null;
      const nextCart = res.data || EMPTY_CART;
      setCart(nextCart);
      setLoading(false);
      return nextCart;
    } catch (err) {
      if (reqSeqRef.current !== seq || controller.signal.aborted || err?.isAborted) return null;
      setLoading(false);
      setError(getUserFriendlyErrorMessage(err, 'Unable to load your shopping bag.'));
      return null;
    }
  }, []);

  // Initialize guest cart on mount (or server cart if explicitly started in authenticated mode)
  useEffect(() => {
    void refreshCart({ targetMode: initialMode });
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activateAuthenticatedSession = useCallback(
    async (sessionKey = 'authenticated') => {
      // Prevent duplicate concurrent merges
      if (activeMergeRef.current) {
        return activeMergeRef.current;
      }
      // Prevent repeated merge for the same authenticated session
      if (modeRef.current === 'authenticated' && mergedSessionRef.current === sessionKey) {
        return null;
      }

      const promise = (async () => {
        setMergeError(null);
        const guestItems = loadGuestCart();
        let mergeSucceeded = true;

        if (guestItems.length > 0) {
          try {
            await mergeServerCart(guestItems);
            // Clear guest localStorage ONLY after a successful backend merge
            clearGuestCart();
          } catch (err) {
            mergeSucceeded = false;
            const reason = getUserFriendlyErrorMessage(err, '');
            setMergeError(
              reason
                ? `Could not merge your guest bag right now (${reason}). Your saved items were kept.`
                : 'Could not merge your guest bag right now. Your saved items were kept.'
            );
          }
        }

        modeRef.current = 'authenticated';
        setMode('authenticated');
        if (mergeSucceeded) {
          mergedSessionRef.current = sessionKey;
        }
        const freshCart = await refreshCart({ targetMode: 'authenticated' });
        return { mergeSucceeded, cart: freshCart };
      })().finally(() => {
        activeMergeRef.current = null;
      });

      activeMergeRef.current = promise;
      return promise;
    },
    [refreshCart]
  );

  const resetToGuestMode = useCallback(() => {
    mergedSessionRef.current = null;
    activeMergeRef.current = null;
    setMergeError(null);
    modeRef.current = 'guest';
    setMode('guest');
    return refreshCart({ targetMode: 'guest' });
  }, [refreshCart]);

  const addItem = useCallback(
    async ({ variantId, quantity = 1, availableQuantity = null }) => {
      if (!variantId || !Number.isInteger(quantity) || quantity < 1) {
        throw new Error('Please choose a valid quantity.');
      }
      if (quantity > MAX_CART_QTY) {
        throw new Error(`Quantity cannot exceed ${MAX_CART_QTY} per item.`);
      }
      if (mutatingRef.current.has(variantId)) {
        return { ignored: true };
      }

      setVariantMutating(variantId, true);
      try {
        if (modeRef.current === 'authenticated') {
          const seq = reqSeqRef.current + 1;
          reqSeqRef.current = seq;
          const res = await addServerCartItem({ variantId, quantity });
          if (reqSeqRef.current === seq) {
            setCart(res.data || EMPTY_CART);
            setError(null);
          }
          return { ok: true, cart: res.data };
        }

        // Guest mode: combine duplicate variantId & respect max 99 and availableQuantity if known
        const current = loadGuestCart();
        const existing = current.find((i) => i.variantId === variantId);
        if (!existing && current.length >= MAX_CART_ITEMS) {
          throw new Error(`Guest bag supports up to ${MAX_CART_ITEMS} different items.`);
        }
        const nextQty = (existing ? existing.quantity : 0) + quantity;
        if (nextQty > MAX_CART_QTY) {
          throw new Error(`Quantity cannot exceed ${MAX_CART_QTY} per item.`);
        }
        if (Number.isInteger(availableQuantity) && nextQty > availableQuantity) {
          throw new Error(
            availableQuantity <= 0
              ? 'This item is currently out of stock.'
              : `Only ${availableQuantity} unit(s) available for pickup.`
          );
        }

        const nextRaw = existing
          ? current.map((i) => (i.variantId === variantId ? { ...i, quantity: nextQty } : i))
          : [...current, { variantId, quantity: nextQty }];
        saveGuestCart(nextRaw);
        const hydrated = await refreshCart({ targetMode: 'guest' });
        return { ok: true, cart: hydrated };
      } finally {
        setVariantMutating(variantId, false);
      }
    },
    [refreshCart, setVariantMutating]
  );

  const updateQuantity = useCallback(
    async (variantId, quantity) => {
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_CART_QTY) {
        throw new Error(`Quantity must be between 0 and ${MAX_CART_QTY}.`);
      }
      if (mutatingRef.current.has(variantId)) {
        return { ignored: true };
      }

      setVariantMutating(variantId, true);
      try {
        if (modeRef.current === 'authenticated') {
          const seq = reqSeqRef.current + 1;
          reqSeqRef.current = seq;
          const res = await updateServerCartItem(variantId, quantity);
          if (reqSeqRef.current === seq) {
            setCart(res.data || EMPTY_CART);
            setError(null);
          }
          return { ok: true, cart: res.data };
        }

        const current = loadGuestCart();
        const nextRaw =
          quantity === 0
            ? current.filter((i) => i.variantId !== variantId)
            : current.map((i) => (i.variantId === variantId ? { ...i, quantity } : i));
        saveGuestCart(nextRaw);
        const hydrated = await refreshCart({ targetMode: 'guest' });
        return { ok: true, cart: hydrated };
      } finally {
        setVariantMutating(variantId, false);
      }
    },
    [refreshCart, setVariantMutating]
  );

  const removeItem = useCallback(
    async (variantId) => {
      if (mutatingRef.current.has(variantId)) {
        return { ignored: true };
      }

      setVariantMutating(variantId, true);
      try {
        if (modeRef.current === 'authenticated') {
          const seq = reqSeqRef.current + 1;
          reqSeqRef.current = seq;
          const res = await removeServerCartItem(variantId);
          if (reqSeqRef.current === seq) {
            setCart(res.data || EMPTY_CART);
            setError(null);
          }
          return { ok: true, cart: res.data };
        }

        const nextRaw = loadGuestCart().filter((i) => i.variantId !== variantId);
        saveGuestCart(nextRaw);
        const hydrated = await refreshCart({ targetMode: 'guest' });
        return { ok: true, cart: hydrated };
      } finally {
        setVariantMutating(variantId, false);
      }
    },
    [refreshCart, setVariantMutating]
  );

  const clearCart = useCallback(async () => {
    if (clearingRef.current) return { ignored: true };
    clearingRef.current = true;
    setClearing(true);
    try {
      if (modeRef.current === 'authenticated') {
        const seq = reqSeqRef.current + 1;
        reqSeqRef.current = seq;
        const res = await clearServerCart();
        if (reqSeqRef.current === seq) {
          setCart(res.data || EMPTY_CART);
          setError(null);
        }
        return { ok: true, cart: res.data };
      }

      clearGuestCart();
      reqSeqRef.current += 1;
      setCart(EMPTY_CART);
      setError(null);
      return { ok: true, cart: EMPTY_CART };
    } finally {
      clearingRef.current = false;
      setClearing(false);
    }
  }, []);

  const hasIssues = useMemo(
    () => (cart.items || []).some((item) => !item.isAvailable || !item.inStock),
    [cart.items]
  );

  const value = useMemo(
    () => ({
      mode,
      items: cart.items || [],
      subtotalPaise: cart.subtotalPaise || 0,
      itemCount: cart.itemCount || 0,
      cartVersion: cart.cartVersion || 0,
      hasIssues,
      loading,
      error,
      mergeError,
      clearing,
      mutating: clearing || mutatingVariants.size > 0,
      isVariantMutating: (variantId) => mutatingVariants.has(variantId),
      addItem,
      updateQuantity,
      removeItem,
      clearCart,
      refreshCart,
      activateAuthenticatedSession,
      resetToGuestMode,
    }),
    [
      mode,
      cart,
      hasIssues,
      loading,
      error,
      mergeError,
      clearing,
      mutatingVariants,
      addItem,
      updateQuantity,
      removeItem,
      clearCart,
      refreshCart,
      activateAuthenticatedSession,
      resetToGuestMode,
    ]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart must be used within CartProvider');
  }
  return ctx;
}
