import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  IndianRupee,
  RefreshCw,
  ShieldAlert,
  ShoppingBag,
  ShoppingCart,
} from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { getRoleLabel, isAdminRole } from '../features/auth/roles.js';
import { Badge, Button, Card } from '../components/ui/index.js';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import {
  formatCount,
  formatINR,
  getUtcRangePreset,
  getUtcSpanDays,
  parseStrictUtcDate,
} from '../lib/format.js';
import {
  fetchPaymentBreakdownReport,
  fetchSalesReport,
  fetchSummaryReport,
  fetchTopProductsReport,
} from '../features/reports/reportsService.js';
import { SalesTrendChart } from '../features/reports/SalesTrendChart.jsx';
import { PaymentBreakdownCard } from '../features/reports/PaymentBreakdownCard.jsx';
import { TopProductsCard } from '../features/reports/TopProductsCard.jsx';
import { StaffOperationalOverview } from '../features/reports/StaffOperationalOverview.jsx';

const RANGE_PRESETS = Object.freeze([
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
  { days: 90, label: '90d' },
]);

function validateRangeInputs(from, to, groupBy) {
  if (!parseStrictUtcDate(from)) return 'Start date must be a valid YYYY-MM-DD UTC date.';
  if (!parseStrictUtcDate(to)) return 'End date must be a valid YYYY-MM-DD UTC date.';
  const spanDays = getUtcSpanDays(from, to);
  if (spanDays === null || spanDays <= 0) return 'Start date must be on or before end date.';
  if (spanDays > 366) {
    return groupBy === 'month'
      ? 'Summary and product reports support up to 366 UTC days at a time.'
      : 'Date range cannot exceed 366 UTC days.';
  }
  return '';
}

function emptySectionState() {
  return { loading: true, data: null, error: null, forbidden: false };
}

function AdminReportsOverview() {
  const fromId = useId();
  const toId = useId();

  const initialRange = useRef(getUtcRangePreset(30)).current;
  const [appliedRange, setAppliedRange] = useState(initialRange);
  const [draftFrom, setDraftFrom] = useState(initialRange.from);
  const [draftTo, setDraftTo] = useState(initialRange.to);
  const [activePreset, setActivePreset] = useState(30);
  const [rangeError, setRangeError] = useState('');

  const [groupBy, setGroupBy] = useState('day');
  const [sortBy, setSortBy] = useState('revenue');
  const [refreshTick, setRefreshTick] = useState(0);

  const [summary, setSummary] = useState(emptySectionState);
  const [sales, setSales] = useState(emptySectionState);
  const [topProducts, setTopProducts] = useState(emptySectionState);
  const [breakdown, setBreakdown] = useState(emptySectionState);

  const summaryAbortRef = useRef(null);
  const salesAbortRef = useRef(null);
  const topAbortRef = useRef(null);
  const breakdownAbortRef = useRef(null);

  const summarySeqRef = useRef(0);
  const salesSeqRef = useRef(0);
  const topSeqRef = useRef(0);
  const breakdownSeqRef = useRef(0);

  const loadSection = useCallback(async (fetcher, abortRef, seqRef, setter) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setter({ loading: true, data: null, error: null, forbidden: false });
    try {
      const res = await fetcher(controller.signal);
      if (seq !== seqRef.current) return;
      setter({ loading: false, data: res.data, error: null, forbidden: false });
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      const forbidden = err?.status === 403;
      setter({
        loading: false,
        data: null,
        error: forbidden
          ? 'Admin access is required to view financial and sales reports.'
          : getUserFriendlyErrorMessage(err, 'Unable to load report data.'),
        forbidden,
      });
    }
  }, []);

  useEffect(() => {
    loadSection(
      (signal) => fetchSummaryReport(appliedRange, { signal }),
      summaryAbortRef,
      summarySeqRef,
      setSummary
    );
    loadSection(
      (signal) => fetchPaymentBreakdownReport(appliedRange, { signal }),
      breakdownAbortRef,
      breakdownSeqRef,
      setBreakdown
    );
  }, [appliedRange, refreshTick, loadSection]);

  useEffect(() => {
    loadSection(
      (signal) => fetchSalesReport({ ...appliedRange, groupBy }, { signal }),
      salesAbortRef,
      salesSeqRef,
      setSales
    );
  }, [appliedRange, groupBy, refreshTick, loadSection]);

  useEffect(() => {
    loadSection(
      (signal) => fetchTopProductsReport({ ...appliedRange, sortBy, limit: 10 }, { signal }),
      topAbortRef,
      topSeqRef,
      setTopProducts
    );
  }, [appliedRange, sortBy, refreshTick, loadSection]);

  useEffect(() => {
    return () => {
      summaryAbortRef.current?.abort();
      salesAbortRef.current?.abort();
      topAbortRef.current?.abort();
      breakdownAbortRef.current?.abort();
      summarySeqRef.current += 1;
      salesSeqRef.current += 1;
      topSeqRef.current += 1;
      breakdownSeqRef.current += 1;
    };
  }, []);

  const handlePreset = (days) => {
    const next = getUtcRangePreset(days);
    setDraftFrom(next.from);
    setDraftTo(next.to);
    setActivePreset(days);
    setRangeError('');
    setAppliedRange(next);
  };

  const handleApplyRange = (e) => {
    e.preventDefault();
    const validationErr = validateRangeInputs(draftFrom, draftTo, groupBy);
    if (validationErr) {
      setRangeError(validationErr);
      return;
    }
    setRangeError('');
    setActivePreset(null);
    setAppliedRange({ from: draftFrom, to: draftTo });
  };

  const handleRefresh = () => {
    setRefreshTick((t) => t + 1);
  };

  const isAnyLoading =
    summary.loading || sales.loading || topProducts.loading || breakdown.loading;
  const isForbidden =
    summary.forbidden || sales.forbidden || topProducts.forbidden || breakdown.forbidden;

  const summaryData = summary.data;

  const kpiCards = [
    {
      label: 'Recognized Revenue',
      value: summaryData ? formatINR(summaryData.revenuePaise) : null,
      hint: summaryData
        ? `${formatCount(summaryData.paidOrdersCount)} paid ${summaryData.paidOrdersCount === 1 ? 'order' : 'orders'} in range`
        : 'Selected UTC range',
      icon: IndianRupee,
      tone: 'accent',
    },
    {
      label: 'Orders Created',
      value: summaryData ? formatCount(summaryData.totalOrders) : null,
      hint: 'All statuses in UTC range',
      icon: ShoppingCart,
      tone: 'neutral',
    },
    {
      label: 'Pending Pickups',
      value: summaryData ? formatCount(summaryData.pendingPickups) : null,
      hint: summaryData
        ? `${summaryData.pendingPickupsBreakdown.confirmed} confirmed · ${summaryData.pendingPickupsBreakdown.packing} packing · ${summaryData.pendingPickupsBreakdown.readyForPickup} ready`
        : 'Current live queue',
      icon: ShoppingBag,
      tone: 'neutral',
    },
    {
      label: 'Low-Stock Variants',
      value: summaryData ? formatCount(summaryData.lowStockCount) : null,
      hint: 'Current active SKUs ≤ threshold',
      icon: Boxes,
      tone: summaryData?.lowStockCount > 0 ? 'warning' : 'neutral',
    },
    {
      label: 'Needs Manual Review',
      value: summaryData ? formatCount(summaryData.needsManualReviewCount) : null,
      hint: 'Current flagged orders',
      icon: AlertTriangle,
      tone: summaryData?.needsManualReviewCount > 0 ? 'danger' : 'neutral',
    },
  ];

  return (
    <div className="space-y-6">
      <Card padding="p-4 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-ink-muted">
              Date Range
            </span>
            <Badge tone="neutral">UTC</Badge>
            <div className="inline-flex rounded-md border border-border bg-canvas p-0.5">
              {RANGE_PRESETS.map((preset) => (
                <button
                  key={preset.days}
                  type="button"
                  aria-pressed={activePreset === preset.days}
                  onClick={() => handlePreset(preset.days)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    activePreset === preset.days
                      ? 'bg-surface text-ink shadow-sm'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <form
            onSubmit={handleApplyRange}
            noValidate
            className="flex flex-wrap items-end gap-3"
          >
            <div>
              <label htmlFor={fromId} className="block text-xs font-medium text-ink-muted">
                From (UTC)
              </label>
              <input
                id={fromId}
                type="date"
                value={draftFrom}
                onChange={(e) => setDraftFrom(e.target.value)}
                className="mt-1 block rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
            <div>
              <label htmlFor={toId} className="block text-xs font-medium text-ink-muted">
                To (UTC)
              </label>
              <input
                id={toId}
                type="date"
                value={draftTo}
                onChange={(e) => setDraftTo(e.target.value)}
                className="mt-1 block rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
            <Button type="submit" variant="secondary">
              Apply
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={handleRefresh}
              disabled={isAnyLoading}
              aria-label="Refresh reports"
            >
              <RefreshCw
                className={`h-4 w-4 ${isAnyLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </Button>
          </form>
        </div>

        {rangeError ? (
          <p role="alert" className="mt-3 text-xs font-medium text-danger">
            {rangeError}
          </p>
        ) : (
          <p className="mt-3 text-xs text-ink-muted">
            Showing <span className="font-medium text-ink">{appliedRange.from}</span> to{' '}
            <span className="font-medium text-ink">{appliedRange.to}</span> (inclusive UTC
            calendar dates). Operational counts reflect live store state.
          </p>
        )}
      </Card>

      {isForbidden ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-lg border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Access restricted</p>
            <p className="mt-1 text-xs">
              The API denied access to reporting endpoints (HTTP 403). Financial and sales reports
              are restricted to Admin accounts.
            </p>
          </div>
        </div>
      ) : (
        <>
          {summary.error ? (
            <div
              role="alert"
              className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
            >
              <p className="font-medium">Summary KPIs could not be loaded.</p>
              <p className="mt-1 text-xs">{summary.error}</p>
              <button
                type="button"
                onClick={handleRefresh}
                className="mt-3 text-xs font-medium underline underline-offset-2"
              >
                Try again
              </button>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            {kpiCards.map((kpi) => {
              const Icon = kpi.icon;
              const valueClass =
                kpi.tone === 'danger'
                  ? 'text-danger'
                  : kpi.tone === 'warning'
                    ? 'text-warning'
                    : kpi.tone === 'accent'
                      ? 'text-accent'
                      : 'text-ink';

              return (
                <Card key={kpi.label} className="flex flex-col justify-between">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                      {kpi.label}
                    </p>
                    <Icon className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  </div>
                  {summary.loading ? (
                    <div
                      role="status"
                      aria-label={`Loading ${kpi.label}`}
                      className="mt-3 h-8 w-28 animate-pulse rounded bg-subtle"
                    />
                  ) : (
                    <p className={`mt-2 font-display text-3xl font-semibold ${valueClass}`}>
                      {kpi.value ?? '—'}
                    </p>
                  )}
                  <p className="mt-1.5 text-xs text-ink-muted">{kpi.hint}</p>
                </Card>
              );
            })}
          </div>

          {!summary.loading && summaryData ? (
            <div className="grid gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <span className="text-ink-muted">Gross Captured (Range): </span>
                <span className="font-semibold text-ink">
                  {formatINR(summaryData.grossCapturedPaise)}
                </span>
              </div>
              <div>
                <span className="text-ink-muted">Refunds Processed (Range): </span>
                <span className="font-semibold text-danger">
                  {formatINR(summaryData.refundedPaise)}
                </span>
                <span className="text-ink-muted">
                  {' '}
                  ({formatCount(summaryData.refundedOrdersCount)})
                </span>
              </div>
              <div>
                <span className="text-ink-muted">Refunds Pending (Live): </span>
                <span className="font-semibold text-warning">
                  {formatINR(summaryData.refundPendingPaise)}
                </span>
                <span className="text-ink-muted">
                  {' '}
                  ({formatCount(summaryData.refundPendingCount)})
                </span>
              </div>
              <div>
                <span className="text-ink-muted">Orphan Refunds Pending (Live): </span>
                <span className="font-semibold text-ink">
                  {formatINR(summaryData.orphanRefundPendingPaise)}
                </span>
                <span className="text-ink-muted">
                  {' '}
                  ({formatCount(summaryData.orphanRefundPendingCount)})
                </span>
              </div>
            </div>
          ) : null}

          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <SalesTrendChart
                data={sales.data}
                groupBy={groupBy}
                onGroupByChange={setGroupBy}
                loading={sales.loading}
                error={sales.error}
                onRetry={() =>
                  loadSection(
                    (signal) => fetchSalesReport({ ...appliedRange, groupBy }, { signal }),
                    salesAbortRef,
                    salesSeqRef,
                    setSales
                  )
                }
              />
            </div>
            <div>
              <PaymentBreakdownCard
                data={breakdown.data}
                loading={breakdown.loading}
                error={breakdown.error}
                onRetry={() =>
                  loadSection(
                    (signal) => fetchPaymentBreakdownReport(appliedRange, { signal }),
                    breakdownAbortRef,
                    breakdownSeqRef,
                    setBreakdown
                  )
                }
              />
            </div>
          </div>

          <TopProductsCard
            data={topProducts.data}
            sortBy={sortBy}
            onSortByChange={setSortBy}
            loading={topProducts.loading}
            error={topProducts.error}
            onRetry={() =>
              loadSection(
                (signal) =>
                  fetchTopProductsReport({ ...appliedRange, sortBy, limit: 10 }, { signal }),
                topAbortRef,
                topSeqRef,
                setTopProducts
              )
            }
          />
        </>
      )}
    </div>
  );
}

export function OverviewPage() {
  const { user } = useAdminAuth();
  const displayName = user?.name || 'Team Member';
  const roleLabel = getRoleLabel(user?.role);
  const isAdmin = isAdminRole(user?.role);

  return (
    <div className="space-y-6">
      <div className="border-b border-border pb-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">
            Welcome, {displayName}
          </h1>
          <Badge tone={isAdmin ? 'accent' : 'neutral'}>{roleLabel}</Badge>
        </div>
        <p className="mt-2 max-w-2xl text-sm text-ink-muted">
          {isAdmin
            ? 'Live sales, payment, refund, and inventory snapshot for the store. Recognized revenue includes paid, committed orders only and excludes unpaid, cancelled, expired, and refunded orders.'
            : 'Live store pickup queue and low-stock inventory alerts for daily operations.'}
        </p>
      </div>

      {isAdmin ? <AdminReportsOverview /> : <StaffOperationalOverview />}
    </div>
  );
}
