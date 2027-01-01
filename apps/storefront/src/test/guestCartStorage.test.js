import { describe, expect, it } from 'vitest';
import {
  GUEST_CART_STORAGE_KEY,
  MAX_CART_ITEMS,
  MAX_CART_QTY,
  clearGuestCart,
  loadGuestCart,
  sanitizeGuestCartItems,
  saveGuestCart,
} from '../features/cart/guestCartStorage.js';

const id = (n) => n.toString(16).padStart(24, '0');

describe('guestCartStorage (Milestone 4C)', () => {
  it('starts empty, persists only { variantId, quantity }, combines duplicates, and strips untrusted fields', () => {
    expect(loadGuestCart()).toEqual([]);

    const saved = saveGuestCart([
      { variantId: id(1), quantity: 2, pricePaise: 1, name: 'Fake' },
      { variantId: id(1), quantity: 3, stockQuantity: 999 },
      { variantId: id(2), quantity: 1 },
    ]);

    expect(saved).toEqual([
      { variantId: id(1), quantity: 5 },
      { variantId: id(2), quantity: 1 },
    ]);

    const rawStored = window.localStorage.getItem(GUEST_CART_STORAGE_KEY);
    expect(rawStored).not.toContain('pricePaise');
    expect(rawStored).not.toContain('Fake');
    expect(loadGuestCart()).toEqual(saved);

    clearGuestCart();
    expect(loadGuestCart()).toEqual([]);
  });

  it('recovers safely from malformed JSON, invalid ObjectIds, bad quantities, and enforces max 99 / 50 items', () => {
    window.localStorage.setItem(GUEST_CART_STORAGE_KEY, '{not-valid-json');
    expect(loadGuestCart()).toEqual([]);

    window.localStorage.setItem(GUEST_CART_STORAGE_KEY, JSON.stringify({ not: 'array' }));
    expect(loadGuestCart()).toEqual([]);

    const cleaned = sanitizeGuestCartItems([
      { variantId: 'not-an-objectid', quantity: 2 },
      { variantId: id(1), quantity: 0 },
      { variantId: id(1), quantity: -4 },
      { variantId: id(1), quantity: 1.5 },
      { variantId: id(1), quantity: 60 },
      { variantId: id(1), quantity: 55 },
      ...Array.from({ length: 60 }, (_, idx) => ({ variantId: id(idx + 10), quantity: 1 })),
    ]);

    expect(cleaned.length).toBe(MAX_CART_ITEMS);
    expect(cleaned[0]).toEqual({ variantId: id(1), quantity: MAX_CART_QTY });
  });
});
