export const GUEST_CART_STORAGE_KEY = 'cosmetics_guest_cart_v1';
export const MAX_CART_QTY = 99;
export const MAX_CART_ITEMS = 50;

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

/**
 * Validates and sanitizes raw guest cart entries.
 * - Accepts ONLY `{ variantId, quantity }` (strips any stray price/name/stock/image fields).
 * - Validates 24-hex MongoDB ObjectId strings so malformed values cannot break checkout/merge.
 * - Combines duplicate variantIds and clamps quantity to [1, 99].
 * - Limits unique items to 50 to match backend `mergeCartSchema`.
 */
export function sanitizeGuestCartItems(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }

  const combined = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const variantId = typeof entry.variantId === 'string' ? entry.variantId.trim() : '';
    if (!OBJECT_ID_REGEX.test(variantId)) continue;

    const rawQty = entry.quantity;
    if (typeof rawQty !== 'number' || !Number.isInteger(rawQty) || rawQty < 1) continue;

    const nextQty = Math.min((combined.get(variantId) || 0) + rawQty, MAX_CART_QTY);
    if (!combined.has(variantId) && combined.size >= MAX_CART_ITEMS) {
      continue;
    }
    combined.set(variantId, nextQty);
  }

  return Array.from(combined.entries()).map(([variantId, quantity]) => ({
    variantId,
    quantity,
  }));
}

export function loadGuestCart() {
  try {
    const rawText = window.localStorage.getItem(GUEST_CART_STORAGE_KEY);
    if (!rawText) return [];
    const parsed = JSON.parse(rawText);
    return sanitizeGuestCartItems(parsed);
  } catch {
    return [];
  }
}

export function saveGuestCart(items) {
  const sanitized = sanitizeGuestCartItems(items);
  try {
    if (sanitized.length === 0) {
      window.localStorage.removeItem(GUEST_CART_STORAGE_KEY);
    } else {
      window.localStorage.setItem(GUEST_CART_STORAGE_KEY, JSON.stringify(sanitized));
    }
  } catch {
    // Ignore storage quota/privacy errors without crashing storefront
  }
  return sanitized;
}

export function clearGuestCart() {
  try {
    window.localStorage.removeItem(GUEST_CART_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
