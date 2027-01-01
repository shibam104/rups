import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Boxes, RefreshCw, ShoppingBag } from 'lucide-react';
import { Badge, Button, Card } from '../../components/ui/index.js';
import { getUserFriendlyErrorMessage } from '../../lib/errors.js';
import { formatCount } from '../../lib/format.js';
import { fetchStaffOperationalOverview } from './reportsService.js';

export function StaffOperationalOverview() {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const abortRef = useRef(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const data = await fetchStaffOperationalOverview({ signal: controller.signal });
      if (seq !== seqRef.current) return;
      setState({ loading: false, data, error: null });
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      setState({
        loading: false,
        data: null,
        error: getUserFriendlyErrorMessage(err, 'Could not load operational queue.'),
      });
    }
  }, []);

  useEffect(() => {
    load();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [load]);

  const data = state.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-subtle/60 px-4 py-3 text-sm">
        <p className="text-ink-muted">
          Showing live store fulfillment and stock alerts available to Staff accounts. Financial
          and sales reports require Admin access.
        </p>
        <Button
          type="button"
          variant="secondary"
          onClick={load}
          disabled={state.loading}
          className="shrink-0"
        >
          <RefreshCw className={`h-4 w-4 ${state.loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      {state.error ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
        >
          <p className="font-medium">Operational overview unavailable.</p>
          <p className="mt-1 text-xs">{state.error}</p>
          <button
            type="button"
            onClick={load}
            className="mt-3 text-xs font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {[
          {
            label: 'Pending Pickups',
            value: data ? formatCount(data.pendingPickups) : null,
            icon: ShoppingBag,
            hint: 'Active orders awaiting collection',
          },
          {
            label: 'Confirmed',
            value: data ? formatCount(data.confirmedCount) : null,
            icon: ShoppingBag,
            hint: 'Ready to pack',
          },
          {
            label: 'Packing',
            value: data ? formatCount(data.packingCount) : null,
            icon: ShoppingBag,
            hint: 'Being prepared',
          },
          {
            label: 'Ready for Pickup',
            value: data ? formatCount(data.readyForPickupCount) : null,
            icon: ShoppingBag,
            hint: 'Waiting at counter',
          },
          {
            label: 'Low-Stock Variants',
            value: data ? formatCount(data.lowStockCount) : null,
            icon: Boxes,
            hint: 'At or below threshold',
          },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <Card key={kpi.label}>
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                  {kpi.label}
                </p>
                <Icon className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              </div>
              {state.loading ? (
                <div
                  role="status"
                  aria-label={`Loading ${kpi.label}`}
                  className="mt-3 h-8 w-20 animate-pulse rounded bg-subtle"
                />
              ) : (
                <p className="mt-2 font-display text-3xl font-semibold text-ink">
                  {kpi.value ?? '—'}
                </p>
              )}
              <p className="mt-1 text-xs text-ink-muted">{kpi.hint}</p>
            </Card>
          );
        })}
      </div>

      <Card>
        <div className="flex items-center justify-between gap-3 border-b border-border pb-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
              Inventory Alerts
            </p>
            <h2 className="mt-1 font-display text-2xl font-semibold text-ink">
              Low-Stock Variants
            </h2>
          </div>
          {!state.loading && data ? (
            <Badge tone={data.lowStockCount > 0 ? 'warning' : 'success'}>
              {formatCount(data.lowStockCount)} flagged
            </Badge>
          ) : null}
        </div>

        {state.loading ? (
          <div role="status" aria-live="polite" className="mt-4 space-y-2.5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-10 w-full animate-pulse rounded bg-subtle" />
            ))}
            <p className="text-xs text-ink-muted">Loading low-stock alerts...</p>
          </div>
        ) : state.error ? (
          <p className="py-6 text-sm text-ink-muted">Unavailable until data loads.</p>
        ) : data?.lowStockItems?.length === 0 ? (
          <p className="py-8 text-center text-sm text-ink-muted">
            All active variants are currently above their low-stock thresholds.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-border text-left text-sm">
              <thead>
                <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                  <th className="py-2 pr-4">Product / Variant</th>
                  <th className="px-4 py-2">SKU</th>
                  <th className="px-4 py-2 text-right">Available</th>
                  <th className="py-2 pl-4 text-right">Threshold</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(data?.lowStockItems || []).map((item) => (
                  <tr key={item.variantId}>
                    <td className="py-2.5 pr-4">
                      <p className="font-medium text-ink">{item.productName}</p>
                      <p className="text-xs text-ink-muted">{item.label}</p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-ink-muted">
                      {item.sku}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right">
                      <span className="inline-flex items-center gap-1 font-medium text-warning">
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        {formatCount(item.availableQuantity)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap py-2.5 pl-4 text-right text-ink-muted">
                      {formatCount(item.lowStockThreshold)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
