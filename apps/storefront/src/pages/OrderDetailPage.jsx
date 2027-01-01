import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, Clock, RefreshCw, ShieldAlert } from 'lucide-react';
import { useFeedback } from '../context/FeedbackContext.jsx';
import {
  getOrderDisplayState,
  isEligibleForOnlinePaymentRetry,
} from '../features/checkout/orderStatus.js';
import {
  cancelMyOrder,
  getMyOrder,
  getOrderActionErrorMessage,
} from '../features/orders/orderService.js';
import { OrderSnapshotView } from '../features/orders/OrderSnapshotView.jsx';
import { OrderCancelSection } from '../features/orders/OrderCancelSection.jsx';
import { Badge, Button, Card, ErrorState, LoadingState } from '../components/ui/index.js';

export function OrderDetailPage() {
  const { orderId } = useParams();
  const { notify } = useFeedback();

  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const reqSeqRef = useRef(0);
  const abortRef = useRef(null);

  const loadOrder = useCallback(async ({ silent = false } = {}) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = reqSeqRef.current + 1;
    reqSeqRef.current = seq;

    if (!silent) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError('');
    try {
      const res = await getMyOrder(orderId, controller.signal);
      if (reqSeqRef.current !== seq || controller.signal.aborted) return;
      setOrder(res.data || null);
    } catch (err) {
      if (reqSeqRef.current !== seq || controller.signal.aborted || err?.isAborted) return;
      setError(
        err?.status === 404
          ? 'This order could not be found or is not accessible from your account.'
          : getOrderActionErrorMessage(err, 'Unable to load order details right now.')
      );
    } finally {
      if (reqSeqRef.current === seq && !controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [orderId]);

  useEffect(() => {
    void loadOrder();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadOrder]);

  const handleCancelOrder = async (reason) => {
    await cancelMyOrder(order.id, reason);
    notify(`Order ${order.orderNumber} has been cancelled.`, { tone: 'info' });
    await loadOrder({ silent: true });
  };

  if (loading) {
    return (
      <div className="store-container py-16">
        <LoadingState message="Loading order details..." />
      </div>
    );
  }

  if (error && !order) {
    return (
      <div className="store-container py-16">
        <ErrorState
          title="Unable to load order"
          message={error}
          onRetry={() => loadOrder()}
        />
        <div className="mt-6 flex justify-center">
          <Link to="/account/orders" className="text-sm font-medium text-accent hover:underline">
            &larr; Back to My Orders
          </Link>
        </div>
      </div>
    );
  }

  if (!order) return null;

  const display = getOrderDisplayState(order);
  const canResumePayment = isEligibleForOnlinePaymentRetry(order);
  const StatusIcon =
    display.tone === 'success'
      ? CheckCircle2
      : display.tone === 'danger'
        ? ShieldAlert
        : Clock;

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <Link to="/account/orders" className="font-medium text-accent hover:underline">
            &larr; Back to My Orders
          </Link>
          <Button variant="secondary" size="sm" loading={refreshing} onClick={() => loadOrder({ silent: true })}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh Status
          </Button>
        </div>

        {error ? (
          <p
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft/70 px-4 py-3 text-sm text-danger"
          >
            {error}
          </p>
        ) : null}

        <Card>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <StatusIcon
                className={`mt-1 h-7 w-7 shrink-0 ${
                  display.tone === 'success'
                    ? 'text-success'
                    : display.tone === 'danger'
                      ? 'text-danger'
                      : 'text-warning'
                }`}
                aria-hidden="true"
              />
              <div>
                <Badge tone={display.tone}>{display.badge}</Badge>
                <h1 className="mt-2 font-display text-3xl font-semibold text-ink sm:text-4xl">
                  {display.title}
                </h1>
                <p className="mt-1.5 text-sm text-ink-muted">{display.description}</p>
              </div>
            </div>

            <div className="text-left sm:text-right">
              <p className="text-xs uppercase tracking-wider text-ink-muted">Order Number</p>
              <p className="font-mono text-base font-semibold text-ink">{order.orderNumber}</p>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            {canResumePayment ? (
              <Link
                to={`/orders/${encodeURIComponent(order.id)}`}
                className="inline-flex items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
              >
                {order.paymentStatus === 'FAILED'
                  ? 'Retry Online Payment'
                  : 'Complete Online Payment'}
              </Link>
            ) : null}
            <OrderCancelSection
              order={order}
              onConfirmCancel={handleCancelOrder}
              onAfterErrorRefresh={() => loadOrder({ silent: true })}
            />
          </div>
        </Card>

        <OrderSnapshotView order={order} />
      </div>
    </div>
  );
}
