import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, RefreshCw, ShieldAlert, ShoppingBag } from 'lucide-react';
import { Badge, Button, Card, Pagination } from '../components/ui/index.js';
import { formatINR } from '../lib/format.js';
import { formatCatalogError } from '../features/catalog/catalogUtils.js';
import { listAdminOrders } from '../features/orders/ordersService.js';
import {
  ORDER_STATUSES,
  ORDER_STATUS_META,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PAYMENT_STATUS_META,
  RESERVATION_STATUS_META,
  formatUtcDateTime,
  getPaymentMethodLabel,
  getStatusMeta,
} from '../features/orders/orderConstants.js';

export function OrdersPage() {
  const searchId = useId();
  const orderStatusId = useId();
  const paymentStatusId = useId();
  const paymentMethodId = useId();
  const reviewId = useId();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [orderStatus, setOrderStatus] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [needsManualReview, setNeedsManualReview] = useState(''); // '' | 'true' | 'false'
  const [page, setPage] = useState(1);

  const [orders, setOrders] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);

  const abortRef = useRef(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadOrders = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError('');
    setForbidden(false);

    try {
      const reviewBool =
        needsManualReview === 'true'
          ? true
          : needsManualReview === 'false'
            ? false
            : undefined;

      const res = await listAdminOrders(
        {
          q: debouncedQuery || undefined,
          orderStatus: orderStatus || undefined,
          paymentStatus: paymentStatus || undefined,
          paymentMethod: paymentMethod || undefined,
          needsManualReview: reviewBool,
          page,
          limit: 20,
        },
        { signal: controller.signal }
      );
      if (seq !== seqRef.current) return;

      setOrders(Array.isArray(res.data) ? res.data : []);
      setPagination(res.pagination || null);
      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        setForbidden(true);
        setError('You do not have permission to view orders.');
      } else {
        setError(formatCatalogError(err, 'Could not load orders.'));
      }
      setOrders([]);
      setPagination(null);
      setLoading(false);
    }
  }, [debouncedQuery, orderStatus, paymentStatus, paymentMethod, needsManualReview, page]);

  useEffect(() => {
    loadOrders();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [loadOrders]);

  const handleClearFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setOrderStatus('');
    setPaymentStatus('');
    setPaymentMethod('');
    setNeedsManualReview('');
    setPage(1);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">Orders</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
            Store pickup orders only (no shipping or delivery). Advance preparation states, collect
            Pay-at-Store tenders, and review payment statuses directly from backend state.
          </p>
        </div>
        <Button type="button" variant="secondary" onClick={loadOrders} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      <Card padding="p-4 sm:p-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              Search
            </label>
            <input
              id={searchId}
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Order #, name, email, or phone..."
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </div>

          <div>
            <label htmlFor={orderStatusId} className="block text-xs font-medium text-ink-muted">
              Order Status
            </label>
            <select
              id={orderStatusId}
              value={orderStatus}
              onChange={(e) => {
                setOrderStatus(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">All statuses</option>
              {ORDER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {ORDER_STATUS_META[s]?.label || s}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={paymentStatusId} className="block text-xs font-medium text-ink-muted">
              Payment Status
            </label>
            <select
              id={paymentStatusId}
              value={paymentStatus}
              onChange={(e) => {
                setPaymentStatus(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">All statuses</option>
              {PAYMENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PAYMENT_STATUS_META[s]?.label || s}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={paymentMethodId} className="block text-xs font-medium text-ink-muted">
              Payment Method
            </label>
            <select
              id={paymentMethodId}
              value={paymentMethod}
              onChange={(e) => {
                setPaymentMethod(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">All methods</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {getPaymentMethodLabel(m)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={reviewId} className="block text-xs font-medium text-ink-muted">
              Manual Review
            </label>
            <select
              id={reviewId}
              value={needsManualReview}
              onChange={(e) => {
                setNeedsManualReview(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">All orders</option>
              <option value="true">Flagged only</option>
              <option value="false">Not flagged</option>
            </select>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>Date-range filtering is not supported on the current orders listing endpoint.</span>
          <button
            type="button"
            onClick={handleClearFilters}
            className="font-medium text-accent hover:underline"
          >
            Clear filters
          </button>
        </div>
      </Card>

      <Card>
        {forbidden ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Access restricted</p>
              <p className="mt-1 text-xs">{error}</p>
            </div>
          </div>
        ) : loading ? (
          <div role="status" aria-live="polite" className="space-y-3 py-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-14 animate-pulse rounded bg-subtle" />
            ))}
            <p className="text-xs text-ink-muted">Loading orders...</p>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <p className="font-medium">Orders could not be loaded.</p>
            <p className="mt-1 text-xs">{error}</p>
            <button
              type="button"
              onClick={loadOrders}
              className="mt-3 text-xs font-medium underline underline-offset-2"
            >
              Try again
            </button>
          </div>
        ) : orders.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <ShoppingBag className="h-8 w-8 text-ink-muted/60" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-ink">No orders found</p>
            <p className="mt-1 text-xs text-ink-muted">
              Try adjusting your search or filter selection.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-border text-left text-sm">
                <thead>
                  <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                    <th className="py-2.5 pr-4">Order</th>
                    <th className="px-4 py-2.5">Customer</th>
                    <th className="px-4 py-2.5">Order / Pickup</th>
                    <th className="px-4 py-2.5">Payment</th>
                    <th className="px-4 py-2.5">Reservation</th>
                    <th className="px-4 py-2.5 text-right">Total</th>
                    <th className="py-2.5 pl-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {orders.map((order) => {
                    const orderMeta = getStatusMeta(ORDER_STATUS_META, order.orderStatus);
                    const payMeta = getStatusMeta(PAYMENT_STATUS_META, order.paymentStatus);
                    const resMeta = getStatusMeta(RESERVATION_STATUS_META, order.reservationStatus);

                    return (
                      <tr key={order.id}>
                        <td className="whitespace-nowrap py-3 pr-4">
                          <Link
                            to={`/orders/${encodeURIComponent(order.id)}`}
                            className="font-mono text-xs font-semibold text-accent hover:underline"
                          >
                            {order.orderNumber}
                          </Link>
                          <p className="mt-0.5 text-[11px] text-ink-muted">
                            {formatUtcDateTime(order.createdAt)}
                          </p>
                          {order.needsManualReview ? (
                            <div className="mt-1">
                              <Badge tone="danger">
                                <AlertTriangle className="mr-1 h-3 w-3" aria-hidden="true" />
                                Review
                              </Badge>
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <p className="font-medium text-ink">
                            {order.customerSnapshot?.name || 'Customer'}
                          </p>
                          <p className="text-ink-muted">{order.customerSnapshot?.phone || '—'}</p>
                          <p className="text-[11px] text-ink-muted">
                            {order.isGuestOrder ? 'Guest' : 'Registered'}
                          </p>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <Badge tone={orderMeta.tone}>{orderMeta.label}</Badge>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs">
                          <div className="space-y-1">
                            <p className="font-medium text-ink">
                              {getPaymentMethodLabel(order.paymentMethod)}
                            </p>
                            <Badge tone={payMeta.tone}>{payMeta.label}</Badge>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <Badge tone={resMeta.tone}>{resMeta.label}</Badge>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-ink">
                          {formatINR(order.totalPaise)}
                        </td>
                        <td className="whitespace-nowrap py-3 pl-4 text-right">
                          <Link
                            to={`/orders/${encodeURIComponent(order.id)}`}
                            className="text-xs font-medium text-accent hover:underline"
                          >
                            View
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <Pagination pagination={pagination} onPageChange={setPage} disabled={loading} />
          </div>
        )}
      </Card>
    </div>
  );
}
