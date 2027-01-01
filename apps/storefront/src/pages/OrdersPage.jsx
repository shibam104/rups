import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Package } from 'lucide-react';
import { formatInr } from '../lib/format.js';
import {
  formatOrderDate,
  getOrderStatusMeta,
  getPaymentStatusMeta,
  getReservationStatusMeta,
} from '../features/checkout/orderStatus.js';
import {
  ORDER_STATUS_FILTER_OPTIONS,
  getOrderActionErrorMessage,
  listMyOrders,
} from '../features/orders/orderService.js';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
} from '../components/ui/index.js';

const PAGE_LIMIT = 10;

export function OrdersPage() {
  const [orders, setOrders] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [orderStatus, setOrderStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const reqSeqRef = useRef(0);
  const abortRef = useRef(null);

  const loadOrders = useCallback(async (targetPage, targetStatus) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = reqSeqRef.current + 1;
    reqSeqRef.current = seq;

    setLoading(true);
    setError('');
    try {
      const res = await listMyOrders(
        { page: targetPage, limit: PAGE_LIMIT, orderStatus: targetStatus },
        controller.signal
      );
      if (reqSeqRef.current !== seq || controller.signal.aborted) return;
      setOrders(Array.isArray(res.data) ? res.data : []);
      setPagination(res.pagination || null);
    } catch (err) {
      if (reqSeqRef.current !== seq || controller.signal.aborted || err?.isAborted) return;
      setError(getOrderActionErrorMessage(err, 'Unable to load your order history right now.'));
    } finally {
      if (reqSeqRef.current === seq && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadOrders(page, orderStatus);
    return () => {
      abortRef.current?.abort();
    };
  }, [page, orderStatus, loadOrders]);

  const handleStatusChange = (e) => {
    setOrderStatus(e.target.value);
    setPage(1);
  };

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <h1 className="font-display text-4xl font-semibold text-ink sm:text-5xl">My Orders</h1>
          <p className="mt-2 text-sm text-ink-muted">
            Track your store pickup orders, payment status, and reservation details.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="order-status-filter" className="text-xs font-medium text-ink-muted">
            Filter
          </label>
          <select
            id="order-status-filter"
            value={orderStatus}
            onChange={handleStatusChange}
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
          >
            {ORDER_STATUS_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value || 'all'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <LoadingState message="Loading your orders..." />
      ) : error ? (
        <ErrorState
          title="Unable to load orders"
          message={error}
          onRetry={() => loadOrders(page, orderStatus)}
        />
      ) : orders.length === 0 ? (
        <div className="space-y-4">
          <EmptyState
            icon={Package}
            title={orderStatus ? 'No matching orders' : 'No orders yet'}
            description={
              orderStatus
                ? 'Try clearing the status filter to view all of your orders.'
                : 'When you place an in-store pickup order, it will appear here.'
            }
          />
          <div className="flex justify-center gap-4 text-sm">
            {orderStatus ? (
              <button
                type="button"
                onClick={() => {
                  setOrderStatus('');
                  setPage(1);
                }}
                className="font-medium text-accent hover:underline"
              >
                Show all orders
              </button>
            ) : null}
            <Link to="/products" className="font-medium text-accent hover:underline">
              Browse products
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <ul className="space-y-4">
            {orders.map((order) => {
              const orderMeta = getOrderStatusMeta(order.orderStatus);
              const paymentMeta = getPaymentStatusMeta(order.paymentStatus);
              const reservationMeta = getReservationStatusMeta(order.reservationStatus);
              const itemCount = (order.items || []).reduce((sum, i) => sum + (i.quantity || 0), 0);

              return (
                <li key={order.id}>
                  <Link
                    to={`/account/orders/${encodeURIComponent(order.id)}`}
                    className="block rounded-lg border border-border bg-surface p-5 shadow-card transition-colors hover:border-accent/50"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-ink">
                            {order.orderNumber}
                          </span>
                          <Badge tone={orderMeta.tone}>{orderMeta.label}</Badge>
                          <Badge tone={paymentMeta.tone}>Payment: {paymentMeta.label}</Badge>
                          <Badge tone={reservationMeta.tone}>{reservationMeta.label}</Badge>
                        </div>
                        <p className="text-xs text-ink-muted">
                          Placed {formatOrderDate(order.createdAt)} &middot; {itemCount} item
                          {itemCount === 1 ? '' : 's'} &middot;{' '}
                          {order.paymentMethod === 'RAZORPAY' ? 'Online (Razorpay)' : 'Pay at Store'}{' '}
                          &middot; In-store pickup
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-base font-semibold text-ink">
                          {formatInr(order.totalPaise)}
                        </span>
                        <ChevronRight className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                      </div>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>

          {pagination && pagination.totalPages > 1 ? (
            <nav
              aria-label="Order history pagination"
              className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5 text-sm"
            >
              <span className="text-ink-muted">
                Page {pagination.page} of {pagination.totalPages} ({pagination.total} order
                {pagination.total === 1 ? '' : 's'})
              </span>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!pagination.hasPrev}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!pagination.hasNext}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </nav>
          ) : null}
        </div>
      )}

      <div className="mt-8">
        <Link to="/account" className="text-sm font-medium text-accent hover:underline">
          &larr; Back to My Account
        </Link>
      </div>
    </div>
  );
}
