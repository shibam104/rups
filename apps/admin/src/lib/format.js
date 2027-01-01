const INR_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const INR_COMPACT_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

const INT_FORMATTER = new Intl.NumberFormat('en-IN', {
  maximumFractionDigits: 0,
});

const SHORT_DAY_UTC = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

const SHORT_MONTH_UTC = new Intl.DateTimeFormat('en-IN', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats integer paise as INR at the presentation boundary.
 * Returns "—" for unavailable/non-finite values so errors never render as ₹0.00.
 */
export function formatINR(paise) {
  if (typeof paise !== 'number' || !Number.isFinite(paise)) {
    return '—';
  }
  return INR_FORMATTER.format(paise / 100);
}

export function formatINRWhole(paise) {
  if (typeof paise !== 'number' || !Number.isFinite(paise)) {
    return '—';
  }
  return INR_COMPACT_FORMATTER.format(paise / 100);
}

export function formatCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  return INT_FORMATTER.format(value);
}

export function formatBpsPercent(bps) {
  if (typeof bps !== 'number' || !Number.isFinite(bps)) {
    return '—';
  }
  return `${(bps / 100).toFixed(1)}%`;
}

export function formatUtcDateString(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getUtcRangePreset(days, now = new Date()) {
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const fromUtc = new Date(todayUtc.getTime() - (days - 1) * MS_PER_DAY);
  return {
    from: formatUtcDateString(fromUtc),
    to: formatUtcDateString(todayUtc),
  };
}

export function parseStrictUtcDate(dateStr) {
  if (typeof dateStr !== 'string' || !ISO_DATE_RE.test(dateStr)) {
    return null;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

export function getUtcSpanDays(from, to) {
  const start = parseStrictUtcDate(from);
  const end = parseStrictUtcDate(to);
  if (!start || !end) return null;
  return Math.floor((end.getTime() - start.getTime()) / MS_PER_DAY) + 1;
}

export function formatBucketLabel(bucket, groupBy = 'day') {
  if (typeof bucket !== 'string') return '';
  if (groupBy === 'month') {
    const [y, m] = bucket.split('-').map(Number);
    if (!y || !m) return bucket;
    return SHORT_MONTH_UTC.format(new Date(Date.UTC(y, m - 1, 1)));
  }
  const dt = parseStrictUtcDate(bucket);
  return dt ? SHORT_DAY_UTC.format(dt) : bucket;
}
