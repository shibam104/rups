import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Clock, PackageSearch, RefreshCw, ShieldAlert } from 'lucide-react';
import { useFeedback } from '../context/FeedbackContext.jsx';
import {
  getGuestOrderToken,
  listGuestOrderEntries,
} from '../features/checkout/guestOrderStorage.js';
import {
  formatOrderDate,
  getOrderDisplayState,
  isEligibleForOnlinePaymentRetry,
} from '../features/checkout/orderStatus.js';
import {
  cancelGuestOrder,
  getGuestOrder,
  getOrderActionErrorMessage,
} from '../features/orders/orderService.js';
import { OrderSnapshotView } from '../features/orders/OrderSnapshotView.jsx';
import { OrderCancelSection } from '../features/orders/OrderCancelSection.jsx';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  LoadingState,
} from '../components/ui/index.js';

export function GuestOrderLookupPage() {
  const { notify } = useFeedback();
  const [savedEntries] = useState(() => listGuestOrderEntries());
  const [orderNumberInput, setOrderNumberInput] = useState('');
  const [activeOrderNumber, setActiveOrderNumber] = useState('');
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [missingTokenFor, setMissingTokenFor] = useState('');

  const reqSeqRef = useRef(0);
  const abortRef = useRef(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const invalidatePendingLookup = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    reqSeqRef.current += 1;
  }, []);

  const lookupOrder = useCallback(async (rawOrderNumber) => {
    const cleanNumber = String(rawOrderNumber || '').trim();
    if (cleanNumber.length < 5) {
      invalidatePendingLookup();
      setLoading(false);
      setOrder(null);
      setActiveOrderNumber('');
      setMissingTokenFor('');
      setError('Enter a valid order number (for example, ORD-20261230-00001).');
      return;
    }

    const token = getGuestOrderToken(cleanNumber);
    if (!token) {
      invalidatePendingLookup();
      setLoading(false);
      setOrder(null);
      setActiveOrderNumber('');
      setError('');
      setMissingTokenFor(cleanNumber);
      return;
    }

    invalidatePendingLookup();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = reqSeqRef.current;

    setLoading(true);
    setOrder(null);
    setError('');
    setMissingTokenFor('');
    setActiveOrderNumber(cleanNumber);
    try {
      const res = await getGuestOrder(cleanNumber, token, controller.signal);
      if (reqSeqRef.current !== seq || controller.signal.aborted) return;
      setOrder(res.data || null);
    } catch (err) {
      if (reqSeqRef.current !== seq || controller.signal.aborted || err?.isAborted) return;
      setOrder(null);
      setError(
        err?.status === 404
          ? 'We could not verify access to this guest order in the current browser tab.'
          : getOrderActionErrorMessage(err, 'Unable to look up this guest order right now.')
      );
    } finally {
      if (reqSeqRef.current === seq && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [invalidatePendingLookup]);

  const handleSubmit = (e) => {
    e.preventDefault();
    void lookupOrder(orderNumberInput);
  };

  const handleCancelGuestOrder = async (reason) => {
    const token = getGuestOrderToken(order.orderNumber);
    if (!token) {
      throw new Error(
        'Guest order access token is no longer available in this browser tab.'
      );
    }
    await cancelGuestOrder({ orderNumber: order.orderNumber, token, reason });
    notify(`Order ${order.orderNumber} has been cancelled.`, { tone: 'info' });
    await lookupOrder(order.orderNumber);
  };

  const display = order ? getOrderDisplayState(order) : null;
  const StatusIcon =
    display?.tone === 'success'
      ? CheckCircle2
      : display?.tone === 'danger'
        ? ShieldAlert
        : Clock;

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="border-b border-border pb-6">
          <h1 className="font-display text-4xl font-semibold text-ink sm:text-5xl">
            Find Guest Order
          </h1>
          <p className="mt-2 text-sm text-ink-muted">
            Look up guest pickup orders placed in this browser tab. For security, order numbers
            alone cannot access order details without the tab-scoped access token issued at
            checkout.
          </p>
        </div>

        <Card>
          <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Input
                label="Order number"
                name="orderNumber"
                type="text"
                value={orderNumberInput}
                onChange={(e) => {
                  setOrderNumberInput(e.target.value);
                  if (error) setError('');
                  if (missingTokenFor) setMissingTokenFor('');
                }}
                placeholder="ORD-20261230-00001"
              />
            </div>
            <Button type="submit" loading={loading}>
              Look Up Order
            </Button>
          </form>

          {error ? (
            <p
              role="alert"
              className="mt-4 rounded-md border border-danger/25 bg-danger-soft/70 px-3.5 py-2.5 text-sm text-danger"
            >
              {error}
            </p>
          ) : null}

          {missingTokenFor ? (
            <div
              role="alert"
              className="mt-4 rounded-md border border-warning/30 bg-warning-soft p-4 text-sm text-warning"
            >
              <p className="font-medium">Access token unavailable in this tab</p>
              <p className="mt-1 text-xs leading-relaxed">
                No guest access token was found for <strong>{missingTokenFor}</strong> in this
                browser tab. Guest order tokens are cleared when the tab closes and cannot be
                checked using the order number alone. Please check your confirmation email or
                contact the store counter with your order number.
              </p>
            </div>
          ) : null}
        </Card>

        {savedEntries.length > 0 ? (
          <Card>
            <h2 className="font-display text-2xl font-semibold text-ink">
              Guest Orders in This Tab
            </h2>
            <p className="mt-1 text-xs text-ink-muted">
              Select a recent guest order created in this browser tab.
            </p>
            <ul className="mt-4 divide-y divide-border">
              {savedEntries.map((entry) => (
                <li
                  key={entry.orderNumber}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <p className="font-mono text-sm font-semibold text-ink">{entry.orderNumber}</p>
                    {entry.savedAt ? (
                      <p className="text-xs text-ink-muted">
                        Saved {formatOrderDate(entry.savedAt)}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    variant={activeOrderNumber === entry.orderNumber ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => {
                      setOrderNumberInput(entry.orderNumber);
                      void lookupOrder(entry.orderNumber);
                    }}
                  >
                    View Order
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        ) : !order && !loading ? (
          <EmptyState
            icon={PackageSearch}
            title="No guest orders saved in this tab"
            description="Guest order access tokens are stored only for the browser tab where checkout was completed. Sign in if you placed the order with a customer account."
          />
        ) : null}

        {loading ? <LoadingState message="Retrieving guest order..." /> : null}

        {order && display ? (
          <div className="space-y-6">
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
                    <h2 className="mt-2 font-display text-3xl font-semibold text-ink">
                      {display.title}
                    </h2>
                    <p className="mt-1.5 text-sm text-ink-muted">{display.description}</p>
                  </div>
                </div>
                <div className="text-left sm:text-right">
                  <p className="text-xs uppercase tracking-wider text-ink-muted">Order Number</p>
                  <p className="font-mono text-base font-semibold text-ink">{order.orderNumber}</p>
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                {isEligibleForOnlinePaymentRetry(order) ? (
                  <Link
                    to={`/orders/${encodeURIComponent(order.orderNumber)}`}
                    className="inline-flex items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
                  >
                    Complete Online Payment
                  </Link>
                ) : null}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void lookupOrder(order.orderNumber)}
                  disabled={loading}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  Refresh Status
                </Button>
                <OrderCancelSection
                  order={order}
                  onConfirmCancel={handleCancelGuestOrder}
                  onAfterErrorRefresh={() => void lookupOrder(order.orderNumber)}
                />
              </div>
            </Card>

            <OrderSnapshotView order={order} />
          </div>
        ) : null}

        <div className="flex flex-wrap justify-between gap-3 text-sm">
          <Link to="/login" className="font-medium text-ink-muted hover:text-accent">
            Have an account? Sign in
          </Link>
          <Link to="/products" className="font-medium text-accent hover:underline">
            Continue shopping &rarr;
          </Link>
        </div>
      </div>
    </div>
  );
}
