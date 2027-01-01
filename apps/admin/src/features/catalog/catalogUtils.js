import { ApiError, getUserFriendlyErrorMessage } from '../../lib/errors.js';

const RUPEE_PATTERN = /^\d+(?:\.\d{1,2})?$/;
const CLOUDINARY_IMAGE_RE =
  /^https:\/\/res\.cloudinary\.com\/[a-zA-Z0-9_-]+\/image\/upload\/.+/;
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKU_RE = /^[A-Z0-9][A-Z0-9_-]*$/;

export function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Exact string-based INR → integer paise conversion (avoids floating-point drift).
 * Returns `{ paise, error }`.
 */
export function rupeesToPaise(rawInput, { allowZero = false, required = true } = {}) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) {
    return required ? { paise: null, error: 'Price is required.' } : { paise: null, error: '' };
  }
  if (!RUPEE_PATTERN.test(trimmed)) {
    return {
      paise: null,
      error: 'Enter a valid nonnegative INR amount with up to 2 decimal places (e.g. 599 or 599.50).',
    };
  }
  const [rupeePart, paisePart = ''] = trimmed.split('.');
  const paddedPaise = paisePart.padEnd(2, '0');
  const paise = Number(rupeePart) * 100 + Number(paddedPaise);
  if (!Number.isSafeInteger(paise)) {
    return { paise: null, error: 'Amount exceeds safe numeric limits.' };
  }
  if (!allowZero && paise <= 0) {
    return { paise: null, error: 'Price must be greater than ₹0.00.' };
  }
  return { paise, error: '' };
}

export function paiseToRupeesInput(paise) {
  if (typeof paise !== 'number' || !Number.isInteger(paise) || paise < 0) {
    return '';
  }
  const rupees = Math.floor(paise / 100);
  const cents = String(paise % 100).padStart(2, '0');
  return `${rupees}.${cents}`;
}

export function validateSwatchHex(hex) {
  const trimmed = String(hex ?? '').trim();
  if (!trimmed) return { value: null, error: '' };
  if (!HEX_COLOR_RE.test(trimmed)) {
    return { value: null, error: 'Swatch hex must be a 6-digit hex color (e.g. #9C4A52).' };
  }
  return { value: trimmed.toUpperCase(), error: '' };
}

export function validateImageRef(ref, { requireCloudinaryUploadUrl = false } = {}) {
  const url = String(ref?.url ?? '').trim();
  const publicId = String(ref?.publicId ?? '').trim();
  if (!url && !publicId) {
    return { value: null, error: '' };
  }
  if (!url || !publicId) {
    return { value: null, error: 'Both image URL and Cloudinary publicId are required.' };
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') {
      return { value: null, error: 'Image URL must use HTTPS.' };
    }
  } catch {
    return { value: null, error: 'Enter a valid HTTPS image URL.' };
  }
  if (requireCloudinaryUploadUrl && !CLOUDINARY_IMAGE_RE.test(url)) {
    return {
      value: null,
      error: 'Product/variant image URL must be a valid HTTPS res.cloudinary.com/…/image/upload/… URL.',
    };
  }
  const result = { url, publicId };
  if (ref?.alt && String(ref.alt).trim()) result.alt = String(ref.alt).trim();
  if (typeof ref?.isPrimary === 'boolean') result.isPrimary = ref.isPrimary;
  if (typeof ref?.sortOrder === 'number' && Number.isInteger(ref.sortOrder)) {
    result.sortOrder = ref.sortOrder;
  }
  return { value: result, error: '' };
}

/**
 * Formats API errors cleanly, surfacing Zod validation `details[]` when present.
 */
export function formatCatalogError(err, fallback = 'Operation could not be completed.') {
  if (err instanceof ApiError && Array.isArray(err.details) && err.details.length > 0) {
    const first = err.details
      .slice(0, 3)
      .map((d) => (d.field ? `${d.field}: ${d.message}` : d.message))
      .filter(Boolean)
      .join(' · ');
    if (first) return first;
  }
  return getUserFriendlyErrorMessage(err, fallback);
}

/**
 * Flattens categories into hierarchy order with `depth` and builds a descendant ID set
 * map so parent selection disables self and every descendant.
 */
export function buildCategoryHierarchy(categories = []) {
  const byId = new Map();
  const childrenMap = new Map();

  for (const cat of categories) {
    byId.set(cat.id, cat);
    const parentKey = cat.parentId && categories.some((c) => c.id === cat.parentId) ? cat.parentId : '__root__';
    if (!childrenMap.has(parentKey)) childrenMap.set(parentKey, []);
    childrenMap.get(parentKey).push(cat);
  }

  for (const list of childrenMap.values()) {
    list.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));
  }

  const ordered = [];
  const visited = new Set();

  function walk(parentKey, depth) {
    const list = childrenMap.get(parentKey) || [];
    for (const cat of list) {
      if (visited.has(cat.id)) continue;
      visited.add(cat.id);
      ordered.push({ ...cat, depth });
      walk(cat.id, depth + 1);
    }
  }
  walk('__root__', 0);

  // Include any orphaned entries (e.g., filtered subsets)
  for (const cat of categories) {
    if (!visited.has(cat.id)) {
      ordered.push({ ...cat, depth: 0 });
    }
  }

  const descendantsById = new Map();
  function collectDescendants(id, seen = new Set()) {
    if (descendantsById.has(id)) return descendantsById.get(id);
    const set = new Set();
    const kids = childrenMap.get(id) || [];
    for (const kid of kids) {
      if (seen.has(kid.id)) continue;
      seen.add(kid.id);
      set.add(kid.id);
      for (const d of collectDescendants(kid.id, seen)) {
        set.add(d);
      }
    }
    descendantsById.set(id, set);
    return set;
  }

  for (const cat of categories) {
    collectDescendants(cat.id);
  }

  return { ordered, byId, descendantsById };
}

export function buildOptionComboKey(optionNames = [], optionValues = {}) {
  const canonical = [...optionNames]
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
    .map((name) => [name.toLowerCase(), String(optionValues?.[name] ?? '').trim().toLowerCase()]);
  return JSON.stringify(canonical);
}

export function formatOptionValuesSummary(optionValues) {
  if (!optionValues || typeof optionValues !== 'object') return '';
  const entries = Object.entries(optionValues);
  if (entries.length === 0) return '';
  return entries.map(([k, v]) => `${k}: ${v}`).join(' · ');
}
