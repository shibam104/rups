export const MANUAL_ADJUSTMENT_TYPES = Object.freeze([
  'INITIAL_STOCK',
  'RESTOCK',
  'ADJUST_IN',
  'ADJUST_OUT',
]);

export const INVENTORY_TRANSACTION_TYPES = Object.freeze([
  'RESERVE',
  'RELEASE',
  'EXPIRE_RELEASE',
  'COMMIT_SALE',
  'RESTOCK',
  'ADJUST_IN',
  'ADJUST_OUT',
  'RETURN_RESTOCK',
  'INITIAL_STOCK',
]);

export const MANUAL_ADJUSTMENT_META = Object.freeze({
  INITIAL_STOCK: {
    label: 'Initial Stock',
    description: 'Set opening stock once for a zero-stock variant with no prior history.',
    direction: 1,
  },
  RESTOCK: {
    label: 'Restock',
    description: 'Add newly received physical stock to this variant.',
    direction: 1,
  },
  ADJUST_IN: {
    label: 'Adjustment In',
    description: 'Increase on-hand stock after a count correction or finding units.',
    direction: 1,
  },
  ADJUST_OUT: {
    label: 'Adjustment Out',
    description: 'Decrease on-hand stock (damaged, missing, or count correction). Cannot drop below reserved units.',
    direction: -1,
  },
});

export const TRANSACTION_TYPE_META = Object.freeze({
  INITIAL_STOCK: { label: 'Initial Stock', tone: 'accent' },
  RESTOCK: { label: 'Restock', tone: 'success' },
  ADJUST_IN: { label: 'Adjust In', tone: 'success' },
  ADJUST_OUT: { label: 'Adjust Out', tone: 'warning' },
  RESERVE: { label: 'Reserve', tone: 'neutral' },
  RELEASE: { label: 'Release', tone: 'neutral' },
  EXPIRE_RELEASE: { label: 'Expire Release', tone: 'warning' },
  COMMIT_SALE: { label: 'Commit Sale', tone: 'accent' },
  RETURN_RESTOCK: { label: 'Return Restock', tone: 'success' },
});

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

export function isValidObjectId(value) {
  return typeof value === 'string' && OBJECT_ID_RE.test(value.trim());
}

export function getStockStatus(availableQuantity, lowStockThreshold) {
  if (typeof availableQuantity !== 'number' || !Number.isFinite(availableQuantity)) {
    return { label: 'Unknown', tone: 'neutral' };
  }
  if (availableQuantity <= 0) {
    return { label: 'Out of Stock', tone: 'danger' };
  }
  if (typeof lowStockThreshold === 'number' && availableQuantity <= lowStockThreshold) {
    return { label: 'Low Stock', tone: 'warning' };
  }
  return { label: 'In Stock', tone: 'success' };
}

/**
 * Safely computes expected resulting stock position for manual adjustment preview.
 * Backend atomic conditional checks remain authoritative.
 */
export function computeProjectedStock({ stockQuantity, reservedQuantity, type, quantity }) {
  if (
    typeof stockQuantity !== 'number' ||
    typeof reservedQuantity !== 'number' ||
    !Number.isSafeInteger(quantity) ||
    quantity <= 0
  ) {
    return null;
  }

  const meta = MANUAL_ADJUSTMENT_META[type];
  if (!meta) return null;

  const stockDelta = meta.direction * quantity;
  const nextStock = stockQuantity + stockDelta;
  const nextAvailable = nextStock - reservedQuantity;

  if (!Number.isSafeInteger(nextStock)) {
    return { valid: false, warning: 'Resulting stock exceeds safe integer limits.' };
  }
  if (type === 'INITIAL_STOCK' && (stockQuantity !== 0 || reservedQuantity !== 0)) {
    return {
      valid: false,
      stockDelta,
      nextStock,
      nextAvailable,
      warning: 'Initial stock requires 0 on-hand and 0 reserved units (and no prior history).',
    };
  }
  if (nextStock < reservedQuantity) {
    return {
      valid: false,
      stockDelta,
      nextStock,
      nextAvailable,
      warning: `Cannot reduce physical stock below ${reservedQuantity} reserved unit(s).`,
    };
  }

  return {
    valid: true,
    stockDelta,
    nextStock,
    nextAvailable,
    warning: '',
  };
}

export function formatSignedDelta(delta) {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return '—';
  if (delta > 0) return `+${delta}`;
  return String(delta);
}

export function formatUtcTimestamp(isoString) {
  if (!isoString) return '—';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(dt) + ' UTC';
}
