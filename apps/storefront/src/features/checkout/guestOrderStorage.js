/**
 * Tab-scoped guest order capability storage (`sessionStorage`).
 *
 * SECURITY TRADE-OFF:
 * - Stored in `sessionStorage` (NOT `localStorage`, NEVER in URLs, history, Referer headers,
 *   guest cart storage, or console logs) so a guest can reload `/orders/:orderNumber` while
 *   awaiting webhook confirmation or checking status within the same browser tab.
 * - Cleared automatically when the tab closes.
 * - Trade-off: closing the tab removes local access on this device; also any script executing
 *   in the storefront origin could read `sessionStorage`, mitigated by React escaping and CSP.
 */
export const GUEST_ORDERS_STORAGE_KEY = 'cosmetics_guest_orders_v1';
const MAX_STORED_GUEST_ORDERS = 20;

function readMap() {
  try {
    const raw = window.sessionStorage.getItem(GUEST_ORDERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}

export function saveGuestOrderToken(orderNumber, token) {
  if (
    typeof orderNumber !== 'string' ||
    orderNumber.trim().length < 5 ||
    typeof token !== 'string' ||
    token.trim().length < 16
  ) {
    return false;
  }

  const key = orderNumber.trim();
  const next = { ...readMap(), [key]: { token: token.trim(), savedAt: Date.now() } };

  // Keep only the most recent entries to bound tab storage
  const entries = Object.entries(next)
    .filter(([, val]) => val && typeof val.token === 'string')
    .sort(([, a], [, b]) => (b.savedAt || 0) - (a.savedAt || 0))
    .slice(0, MAX_STORED_GUEST_ORDERS);

  try {
    window.sessionStorage.setItem(
      GUEST_ORDERS_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries))
    );
    return true;
  } catch {
    return false;
  }
}

export function getGuestOrderToken(orderNumber) {
  if (typeof orderNumber !== 'string' || !orderNumber.trim()) {
    return null;
  }
  const map = readMap();
  const entry = map[orderNumber.trim()];
  if (!entry || typeof entry.token !== 'string' || entry.token.trim().length < 16) {
    return null;
  }
  return entry.token.trim();
}

export function listGuestOrderEntries() {
  const map = readMap();
  return Object.entries(map)
    .filter(([, val]) => val && typeof val.token === 'string' && val.token.trim().length >= 16)
    .map(([orderNumber, val]) => ({
      orderNumber,
      savedAt: typeof val.savedAt === 'number' ? val.savedAt : null,
    }))
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

export function removeGuestOrderToken(orderNumber) {
  if (typeof orderNumber !== 'string' || !orderNumber.trim()) return;
  const map = readMap();
  delete map[orderNumber.trim()];
  try {
    if (Object.keys(map).length === 0) {
      window.sessionStorage.removeItem(GUEST_ORDERS_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(GUEST_ORDERS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage cleanup errors
  }
}
