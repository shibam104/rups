import { z } from 'zod';

export const REPORT_TIMEZONE = 'UTC';
export const DEFAULT_RANGE_DAYS = 30;
export const MAX_DAY_RANGE_DAYS = 366;
export const MAX_MONTH_RANGE_DAYS = 1096;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export function parseStrictUtcDate(dateStr) {
  if (typeof dateStr !== 'string' || !ISO_DATE_RE.test(dateStr)) {
    return null;
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt;
}

export function formatUtcDate(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatUtcMonth(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function resolveUtcDateRange({ from, to, groupBy = 'day' } = {}, now = new Date()) {
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  let fromDate;
  let toDate;

  if (!from && !to) {
    toDate = todayUtc;
    fromDate = new Date(todayUtc.getTime() - (DEFAULT_RANGE_DAYS - 1) * MS_PER_DAY);
  } else if (from && !to) {
    fromDate = parseStrictUtcDate(from);
    toDate = new Date(fromDate.getTime() + (DEFAULT_RANGE_DAYS - 1) * MS_PER_DAY);
  } else if (!from && to) {
    toDate = parseStrictUtcDate(to);
    fromDate = new Date(toDate.getTime() - (DEFAULT_RANGE_DAYS - 1) * MS_PER_DAY);
  } else {
    fromDate = parseStrictUtcDate(from);
    toDate = parseStrictUtcDate(to);
  }

  const endExclusiveUtc = new Date(
    Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth(), toDate.getUTCDate() + 1)
  );
  const spanDays = Math.floor((toDate.getTime() - fromDate.getTime()) / MS_PER_DAY) + 1;

  return {
    from: formatUtcDate(fromDate),
    to: formatUtcDate(toDate),
    startUtc: fromDate,
    endExclusiveUtc,
    spanDays,
    groupBy,
    timezone: REPORT_TIMEZONE,
  };
}

const isoDateParamSchema = z
  .string()
  .trim()
  .regex(ISO_DATE_RE, 'Date must be in YYYY-MM-DD format (UTC)')
  .refine((val) => parseStrictUtcDate(val) !== null, 'Date must be a valid calendar date');

function addDateRangeChecks(schema, { maxDaysResolver = () => MAX_DAY_RANGE_DAYS } = {}) {
  return schema.superRefine((data, ctx) => {
    const fromDate = data.from ? parseStrictUtcDate(data.from) : null;
    const toDate = data.to ? parseStrictUtcDate(data.to) : null;

    if (fromDate && toDate) {
      if (fromDate.getTime() > toDate.getTime()) {
        ctx.addIssue({
          code: 'custom',
          path: ['from'],
          message: '"from" date must be on or before "to" date',
        });
        return;
      }

      const spanDays = Math.floor((toDate.getTime() - fromDate.getTime()) / MS_PER_DAY) + 1;
      const maxDays = maxDaysResolver(data);
      if (spanDays > maxDays) {
        ctx.addIssue({
          code: 'custom',
          path: ['to'],
          message: `Date range cannot exceed ${maxDays} days for this report`,
        });
      }
    }
  });
}

const baseDateRangeQuery = z
  .object({
    from: isoDateParamSchema.optional(),
    to: isoDateParamSchema.optional(),
  })
  .strict();

export const reportSummarySchema = {
  query: addDateRangeChecks(baseDateRangeQuery),
};

export const reportSalesSchema = {
  query: addDateRangeChecks(
    baseDateRangeQuery
      .extend({
        groupBy: z.enum(['day', 'month']).default('day'),
      })
      .strict(),
    {
      maxDaysResolver: (data) =>
        data.groupBy === 'month' ? MAX_MONTH_RANGE_DAYS : MAX_DAY_RANGE_DAYS,
    }
  ),
};

export const reportTopProductsSchema = {
  query: addDateRangeChecks(
    baseDateRangeQuery
      .extend({
        limit: z.coerce.number().int().min(1).max(50).default(10),
        sortBy: z.enum(['revenue', 'quantity']).default('revenue'),
      })
      .strict()
  ),
};

export const reportPaymentBreakdownSchema = {
  query: addDateRangeChecks(baseDateRangeQuery),
};
