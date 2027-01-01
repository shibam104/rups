const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Formats integer paise from the backend into INR display text.
 * Never performs floating-point pricing calculations on the client.
 */
export function formatInr(paise) {
  if (typeof paise !== 'number' || !Number.isInteger(paise)) {
    return inrFormatter.format(0);
  }
  return inrFormatter.format(paise / 100);
}

/**
 * Formats a product's backend min/max variant price range.
 * Shows a single price when min === max, otherwise "₹min – ₹max".
 */
export function formatPriceRange(minPricePaise, maxPricePaise) {
  if (!Number.isInteger(minPricePaise) && !Number.isInteger(maxPricePaise)) {
    return 'Price unavailable';
  }
  const min = Number.isInteger(minPricePaise) ? minPricePaise : maxPricePaise;
  const max = Number.isInteger(maxPricePaise) ? maxPricePaise : minPricePaise;
  if (min === max) {
    return formatInr(min);
  }
  return `${formatInr(min)} – ${formatInr(max)}`;
}

/**
 * Converts a user-entered rupee string (e.g. "499", "499.5", "499.99") to integer paise
 * using exact decimal string parsing (never floating-point multiplication).
 * Returns `undefined` for empty input, or `null` for invalid/negative/extra-decimal input.
 */
export function rupeesToPaise(rawValue) {
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue ?? '').trim();
  if (!trimmed) {
    return undefined;
  }
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const rupees = Number.parseInt(match[1], 10);
  const paisePart = match[2] ? Number.parseInt(match[2].padEnd(2, '0'), 10) : 0;
  const total = rupees * 100 + paisePart;
  if (!Number.isSafeInteger(total) || total < 0) {
    return null;
  }
  return total;
}
