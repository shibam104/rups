import { useMemo, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { Card } from '../../components/ui/index.js';
import { formatBucketLabel, formatCount, formatINR, formatINRWhole } from '../../lib/format.js';

const CHART_WIDTH = 720;
const CHART_HEIGHT = 240;
const PADDING = { top: 20, right: 16, bottom: 38, left: 68 };
const PLOT_W = CHART_WIDTH - PADDING.left - PADDING.right;
const PLOT_H = CHART_HEIGHT - PADDING.top - PADDING.bottom;

export function SalesTrendChart({
  data,
  groupBy,
  onGroupByChange,
  loading,
  error,
  onRetry,
}) {
  const [activeIndex, setActiveIndex] = useState(null);

  const series = data?.series || [];
  const totals = data?.totals || null;

  const { maxPaise, hasActivity, labelIndices } = useMemo(() => {
    let peak = 0;
    let active = false;
    for (const point of series) {
      if (
        point.revenuePaise > 0 ||
        point.refundedPaise > 0 ||
        point.orderCount > 0
      ) {
        active = true;
      }
      const candidate = Math.max(point.revenuePaise, point.refundedPaise);
      if (candidate > peak) peak = candidate;
    }

    const indices = new Set();
    if (series.length > 0) {
      const maxLabels = 7;
      if (series.length <= maxLabels) {
        series.forEach((_, idx) => indices.add(idx));
      } else {
        const step = (series.length - 1) / (maxLabels - 1);
        for (let i = 0; i < maxLabels; i += 1) {
          indices.add(Math.round(i * step));
        }
      }
    }

    return { maxPaise: peak > 0 ? peak : 10000, hasActivity: active, labelIndices: indices };
  }, [series]);

  const activePoint =
    activeIndex !== null && series[activeIndex] ? series[activeIndex] : null;

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const slotW = series.length > 0 ? PLOT_W / series.length : PLOT_W;
  const barW = Math.max(2, Math.min(34, slotW * 0.68));

  return (
    <Card className="flex h-full flex-col">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
            Sales Trend (UTC)
          </p>
          <h2 className="mt-1 font-display text-2xl font-semibold text-ink">
            Recognized Revenue &amp; Orders
          </h2>
        </div>

        <div
          role="group"
          aria-label="Sales trend grouping"
          className="inline-flex rounded-md border border-border bg-canvas p-0.5"
        >
          {['day', 'month'].map((mode) => {
            const selected = groupBy === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={selected}
                onClick={() => onGroupByChange(mode)}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  selected
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {mode === 'day' ? 'Daily' : 'Monthly'}
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-1 flex-col justify-center gap-3 py-10"
        >
          <div className="h-44 w-full animate-pulse rounded-md bg-subtle" />
          <p className="text-center text-xs text-ink-muted">Loading sales series...</p>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="my-6 rounded-md border border-danger/25 bg-danger-soft p-4 text-sm text-danger"
        >
          <p className="font-medium">Sales trend could not be loaded.</p>
          <p className="mt-1 text-xs">{error}</p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 text-xs font-medium underline underline-offset-2"
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : !hasActivity ? (
        <div className="flex flex-1 flex-col items-center justify-center py-12 text-center">
          <BarChart3 className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-ink">No sales recorded in this range</p>
          <p className="mt-1 max-w-sm text-xs text-ink-muted">
            Paid online captures and collected Pay-at-Store orders for the selected UTC dates will
            appear here.
          </p>
        </div>
      ) : (
        <div className="mt-4 flex flex-1 flex-col">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-accent" aria-hidden="true" />
                Recognized revenue
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-danger/70" aria-hidden="true" />
                Confirmed refunds
              </span>
            </div>
            <div aria-live="polite" className="min-h-[1rem] text-right">
              {activePoint ? (
                <span className="font-medium text-ink">
                  {formatBucketLabel(activePoint.bucket, groupBy)} &middot;{' '}
                  {formatINR(activePoint.revenuePaise)} &middot;{' '}
                  {formatCount(activePoint.orderCount)} paid{' '}
                  {activePoint.orderCount === 1 ? 'order' : 'orders'}
                  {activePoint.refundedPaise > 0
                    ? ` · Refunded ${formatINR(activePoint.refundedPaise)}`
                    : ''}
                </span>
              ) : totals ? (
                <span>
                  Range total: {formatINR(totals.revenuePaise)} (
                  {formatCount(totals.orderCount)} paid{' '}
                  {totals.orderCount === 1 ? 'order' : 'orders'})
                </span>
              ) : null}
            </div>
          </div>

          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
              className="h-auto w-full min-w-[420px]"
              role="img"
              aria-label={`Sales trend chart grouped by ${groupBy} in UTC from ${data.dateRange.from} to ${data.dateRange.to}. Total recognized revenue ${formatINR(totals?.revenuePaise)}.`}
            >
              <title>Recognized revenue trend ({groupBy}, UTC)</title>

              {yTicks.map((ratio) => {
                const y = PADDING.top + PLOT_H - ratio * PLOT_H;
                const val = Math.round(maxPaise * ratio);
                return (
                  <g key={ratio}>
                    <line
                      x1={PADDING.left}
                      y1={y}
                      x2={PADDING.left + PLOT_W}
                      y2={y}
                      stroke="#E2DDD6"
                      strokeDasharray={ratio === 0 ? undefined : '3 3'}
                    />
                    <text
                      x={PADDING.left - 8}
                      y={y + 4}
                      textAnchor="end"
                      fill="#5E5455"
                      fontSize="10"
                    >
                      {formatINRWhole(val)}
                    </text>
                  </g>
                );
              })}

              {series.map((point, idx) => {
                const xCenter = PADDING.left + idx * slotW + slotW / 2;
                const revH =
                  point.revenuePaise > 0
                    ? Math.max(2, (point.revenuePaise / maxPaise) * PLOT_H)
                    : 0;
                const refH =
                  point.refundedPaise > 0
                    ? Math.max(2, (point.refundedPaise / maxPaise) * PLOT_H)
                    : 0;
                const isSelected = activeIndex === idx;
                const hasRefund = refH > 0;
                const revW = hasRefund ? Math.max(2, barW * 0.62) : barW;
                const refW = hasRefund ? Math.max(2, barW * 0.34) : 0;

                return (
                  <g
                    key={point.bucket}
                    tabIndex={0}
                    role="button"
                    aria-label={`${formatBucketLabel(point.bucket, groupBy)}: Revenue ${formatINR(point.revenuePaise)}, Refunds ${formatINR(point.refundedPaise)}, Paid orders ${point.orderCount}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseLeave={() => setActiveIndex(null)}
                    onFocus={() => setActiveIndex(idx)}
                    onBlur={() => setActiveIndex(null)}
                    className="cursor-pointer focus:outline-none"
                  >
                    <rect
                      x={PADDING.left + idx * slotW}
                      y={PADDING.top}
                      width={slotW}
                      height={PLOT_H}
                      fill={isSelected ? 'rgba(156, 74, 82, 0.08)' : 'transparent'}
                    />
                    {revH > 0 ? (
                      <rect
                        x={hasRefund ? xCenter - (revW + refW + 1) / 2 : xCenter - revW / 2}
                        y={PADDING.top + PLOT_H - revH}
                        width={revW}
                        height={revH}
                        rx="2"
                        fill={isSelected ? '#823B42' : '#9C4A52'}
                      />
                    ) : null}
                    {refH > 0 ? (
                      <rect
                        x={
                          revH > 0
                            ? xCenter - (revW + refW + 1) / 2 + revW + 1
                            : xCenter - refW / 2
                        }
                        y={PADDING.top + PLOT_H - refH}
                        width={refW}
                        height={refH}
                        rx="2"
                        fill="rgba(158, 42, 43, 0.72)"
                      />
                    ) : null}
                    {labelIndices.has(idx) ? (
                      <text
                        x={xCenter}
                        y={CHART_HEIGHT - 12}
                        textAnchor="middle"
                        fill="#5E5455"
                        fontSize="10"
                      >
                        {formatBucketLabel(point.bucket, groupBy)}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>
          </div>

          <details className="mt-3 border-t border-border pt-3">
            <summary className="cursor-pointer text-xs font-medium text-ink-muted hover:text-ink">
              View data table ({series.length} {groupBy === 'month' ? 'months' : 'days'})
            </summary>
            <div className="mt-2 max-h-56 overflow-auto rounded-md border border-border">
              <table className="min-w-full divide-y divide-border text-left text-xs">
                <thead className="bg-canvas text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Date (UTC)</th>
                    <th className="px-3 py-2 text-right font-medium">Recognized</th>
                    <th className="px-3 py-2 text-right font-medium">Gross Captured</th>
                    <th className="px-3 py-2 text-right font-medium">Refunded</th>
                    <th className="px-3 py-2 text-right font-medium">Paid Orders</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-surface">
                  {series.map((row) => (
                    <tr key={row.bucket}>
                      <td className="whitespace-nowrap px-3 py-1.5 font-medium text-ink">
                        {row.bucket}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right text-ink">
                        {formatINR(row.revenuePaise)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right text-ink-muted">
                        {formatINR(row.grossCapturedPaise)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right text-danger">
                        {formatINR(row.refundedPaise)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right text-ink">
                        {formatCount(row.orderCount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}
    </Card>
  );
}
