/**
 * Tab-scoped checkout idempotency storage (`sessionStorage`).
 *
 * SECURITY:
 * - Persists ONLY `{ digest, key, savedAt }`, where `digest` is a SHA-256 hex digest
 *   of the canonical checkout fingerprint. Raw guest contact details, items, and notes
 *   are NEVER persisted here.
 * - Never written to `localStorage`, URLs, logs, analytics, or guest cart storage.
 * - Fails closed: if sessionStorage cannot be written, throws so checkout refuses to
 *   submit without reload-safe idempotency.
 */
export const CHECKOUT_IDEMPOTENCY_STORAGE_KEY = 'cosmetics_checkout_idempotency_v1';

function createRandomKey() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashCheckoutFingerprint(fingerprint) {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    const err = new Error(
      'Unable to safely persist your checkout session in this browser. Please try a modern browser over HTTPS.'
    );
    err.code = 'CHECKOUT_STORAGE_UNAVAILABLE';
    throw err;
  }
  const bytes = new TextEncoder().encode(String(fingerprint));
  const buffer = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function readStoredRecord() {
  try {
    const raw = window.sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.digest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(parsed.digest) ||
      typeof parsed.key !== 'string' ||
      parsed.key.length < 16
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function getOrPersistCheckoutIdempotencyKey(fingerprint) {
  const digest = await hashCheckoutFingerprint(fingerprint);
  const existing = readStoredRecord();

  if (existing && existing.digest === digest) {
    return { key: existing.key, digest, reused: true };
  }

  const key = createRandomKey();
  try {
    window.sessionStorage.setItem(
      CHECKOUT_IDEMPOTENCY_STORAGE_KEY,
      JSON.stringify({ digest, key, savedAt: Date.now() })
    );
  } catch {
    const err = new Error(
      'Unable to save your checkout request safely in this browser tab. Please enable session storage before placing your order.'
    );
    err.code = 'CHECKOUT_STORAGE_UNAVAILABLE';
    throw err;
  }

  return { key, digest, reused: false };
}

export function clearCheckoutIdempotencyKey(expectedKey = null) {
  try {
    if (expectedKey) {
      const existing = readStoredRecord();
      if (existing && existing.key !== expectedKey) {
        return;
      }
    }
    window.sessionStorage.removeItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY);
  } catch {
    // Ignore cleanup errors after order creation has already completed
  }
}
