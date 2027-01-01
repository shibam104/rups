export const TAX_MODES = Object.freeze(['NONE', 'INCLUSIVE', 'EXCLUSIVE']);

export const SETTING_LIMITS = Object.freeze({
  onlineReservationTtlMinutes: { min: 5, max: 120 },
  pickupReservationTtlHours: { min: 1, max: 168 },
  taxLabelMaxLength: 40,
  defaultTaxRateBps: { min: 0, max: 10000 },
  maxActiveGuestPickupOrders: { min: 1, max: 20 },
  maxActiveCustomerPickupOrders: { min: 1, max: 20 },
});

export function formatTaxRatePercent(bps) {
  if (typeof bps !== 'number' || !Number.isFinite(bps)) return '—';
  return `${(bps / 100).toFixed(2)}%`;
}

export function validateSettingsDraft(draft) {
  const errors = {};
  const payload = {};

  const parseIntField = (key, label, { min, max }) => {
    const raw = String(draft[key] ?? '').trim();
    if (!/^\d+$/.test(raw)) {
      errors[key] = `${label} must be a whole number between ${min} and ${max}.`;
      return null;
    }
    const num = Number(raw);
    if (!Number.isSafeInteger(num) || num < min || num > max) {
      errors[key] = `${label} must be between ${min} and ${max}.`;
      return null;
    }
    return num;
  };

  const onlineTtl = parseIntField(
    'onlineReservationTtlMinutes',
    'Online reservation TTL',
    SETTING_LIMITS.onlineReservationTtlMinutes
  );
  if (onlineTtl !== null) payload.onlineReservationTtlMinutes = onlineTtl;

  const pickupTtl = parseIntField(
    'pickupReservationTtlHours',
    'Pay-at-Store reservation TTL',
    SETTING_LIMITS.pickupReservationTtlHours
  );
  if (pickupTtl !== null) payload.pickupReservationTtlHours = pickupTtl;

  if (!TAX_MODES.includes(draft.taxMode)) {
    errors.taxMode = 'Select a valid tax mode (NONE, INCLUSIVE, or EXCLUSIVE).';
  } else {
    payload.taxMode = draft.taxMode;
  }

  const taxLabel = String(draft.taxLabel ?? '').trim();
  if (!taxLabel || taxLabel.length > SETTING_LIMITS.taxLabelMaxLength) {
    errors.taxLabel = `Tax label must be 1–${SETTING_LIMITS.taxLabelMaxLength} characters.`;
  } else {
    payload.taxLabel = taxLabel;
  }

  const taxRateBps = parseIntField(
    'defaultTaxRateBps',
    'Default tax rate (bps)',
    SETTING_LIMITS.defaultTaxRateBps
  );
  if (taxRateBps !== null) payload.defaultTaxRateBps = taxRateBps;

  const guestCap = parseIntField(
    'maxActiveGuestPickupOrders',
    'Max active guest pickup orders',
    SETTING_LIMITS.maxActiveGuestPickupOrders
  );
  if (guestCap !== null) payload.maxActiveGuestPickupOrders = guestCap;

  const customerCap = parseIntField(
    'maxActiveCustomerPickupOrders',
    'Maximum active customer pickup orders',
    SETTING_LIMITS.maxActiveCustomerPickupOrders
  );
  if (customerCap !== null) payload.maxActiveCustomerPickupOrders = customerCap;

  return { errors, payload };
}

export function diffSettings(current, next) {
  if (!current || !next) return [];
  const fields = [
    { key: 'onlineReservationTtlMinutes', label: 'Online Reservation TTL (minutes)' },
    { key: 'pickupReservationTtlHours', label: 'Pay-at-Store Reservation TTL (hours)' },
    { key: 'taxMode', label: 'Tax Mode' },
    { key: 'taxLabel', label: 'Tax Label' },
    { key: 'defaultTaxRateBps', label: 'Default Tax Rate (bps)' },
    { key: 'maxActiveGuestPickupOrders', label: 'Max Active Guest Pickup Orders' },
    { key: 'maxActiveCustomerPickupOrders', label: 'Maximum Active Customer Pickup Orders' },
  ];
  return fields
    .filter((f) => current[f.key] !== next[f.key])
    .map((f) => ({
      ...f,
      before: String(current[f.key] ?? '—'),
      after: String(next[f.key] ?? '—'),
    }));
}
