import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, ShieldAlert } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useFeedback } from '../context/FeedbackContext.jsx';
import {
  createRazorpayPaymentOrder,
  getGuestOrder,
  getMyOrder,
  verifyRazorpayPayment,
} from '../features/checkout/checkoutService.js';
import { getCheckoutErrorMessage } from '../features/checkout/checkoutValidation.js';
import { getGuestOrderToken } from '../features/checkout/guestOrderStorage.js';
import { openRazorpayCheckout } from '../features/checkout/razorpaySdk.js';
import {
  getOrderDisplayState,
  isEligibleForOnlinePaymentRetry,
  isObjectId,
  shouldStopOrderPolling,
} from '../features/checkout/orderStatus.js';
import { cancelGuestOrder, cancelMyOrder } from '../features/orders/orderService.js';
import { OrderSnapshotView } from '../features/orders/OrderSnapshotView.jsx';
import { OrderCancelSection } from '../features/orders/OrderCancelSection.jsx';
import { Badge, Button, Card, ErrorState, LoadingState } from '../components/ui/index.js';

const AMBIGUOUS_CODES = new Set([
  'PAYMENT_INITIATION_AMBIGUOUS',
  'PAYMENT_INITIATION_PENDING_RECONCILIATION',
  'PAYMENT_INITIATION_IN_PROGRESS',
]);

export function OrderConfirmationPage({ pollIntervalMs = 3000, maxPollAttempts = 10 }) {
  const { orderRef } = useParams();
  const location = useLocation();
  const { isAuthenticated, isInitializing } = useAuth();
  const { notify } = useFeedback();

  const navState = location.state || {};
  const decodedRef = decodeURIComponent(orderRef || '');

  const [order, setOrder] = useState(navState.order || null);
  const [loading, setLoading] = useState(!navState.order);
  const [loadError, setLoadError] = useState('');
  const [missingToken, setMissingToken] = useState(false);

  const [verificationReceived, setVerificationReceived] = useState(
    Boolean(navState.verificationReceived)
  );
  const [awaitingWebhook, setAwaitingWebhook] = useState(Boolean(navState.awaitingWebhook));
  const [paymentError, setPaymentError] = useState(navState.paymentError || '');
  const [paymentErrorCode, setPaymentErrorCode] = useState(navState.paymentErrorCode || null);
  const [modalDismissed, setModalDismissed] = useState(Boolean(navState.modalDismissed));
  const [pollWarning, setPollWarning] = useState('');
  const [pollingTimedOut, setPollingTimedOut] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [retryingPayment, setRetryingPayment] = useState(false);

  const mountedRef = useRef(true);
  const retryingRef = useRef(false);
  const pollAttemptsRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const guestToken = isAuthenticated
    ? null
    : navState.guestTokenInMemory || getGuestOrderToken(order?.orderNumber || decodedRef);

  const fetchLatestOrder = useCallback(
    async ({ signal, silent = false } = {}) => {
      if (isAuthenticated && isObjectId(decodedRef)) {
        const res = await getMyOrder(decodedRef, signal);
        return res.data;
      }

      const targetOrderNumber = order?.orderNumber || decodedRef;
      const token = navState.guestTokenInMemory || getGuestOrderToken(targetOrderNumber);
      if (!token) {
        if (!silent && mountedRef.current) {
          setMissingToken(true);
        }
        return null;
      }
      const res = await getGuestOrder(targetOrderNumber, token, signal);
      return res.data;
    },
    [decodedRef, isAuthenticated, navState.guestTokenInMemory, order?.orderNumber]
  );

  // Initial authoritative order fetch once auth initialization settles
  useEffect(() => {
    if (isInitializing) return;

    const controller = new AbortController();
    (async () => {
      if (!order) setLoading(true);
      setLoadError('');
      setMissingToken(false);
      try {
        const latest = await fetchLatestOrder({ signal: controller.signal });
        if (!mountedRef.current) return;
        if (latest) {
          setOrder(latest);
          if (shouldStopOrderPolling(latest)) {
            setAwaitingWebhook(false);
          }
        }
      } catch (err) {
        if (err?.isAborted || !mountedRef.current) return;
        if (!order) {
          setLoadError(
            err?.status === 404
              ? 'We could not find this order or verify access in this browser session.'
              : getCheckoutErrorMessage(err)
          );
        } else {
          setPollWarning('Could not refresh the latest order status right now.');
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    })();

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isInitializing, isAuthenticated, decodedRef]);

  // Bounded background polling for Razorpay confirmation pending webhook
  const shouldPoll = Boolean(
    !isInitializing &&
      order &&
      (verificationReceived || awaitingWebhook) &&
      !shouldStopOrderPolling(order)
  );

  useEffect(() => {
    if (!shouldPoll) {
      setIsPolling(false);
      if (order && shouldStopOrderPolling(order)) {
        setAwaitingWebhook(false);
      }
      return undefined;
    }

    let cancelled = false;
    let timerId = null;

    setIsPolling(true);
    setPollingTimedOut(false);

    const scheduleNext = () => {
      if (cancelled) return;
      if (pollAttemptsRef.current >= maxPollAttempts) {
        setIsPolling(false);
        setPollingTimedOut(true);
        return;
      }

      timerId = window.setTimeout(async () => {
        if (cancelled) return;
        pollAttemptsRef.current += 1;
        try {
          const latest = await fetchLatestOrder({ silent: true });
          if (cancelled || !mountedRef.current) return;
          if (latest) {
            setOrder(latest);
            setPollWarning('');
            if (shouldStopOrderPolling(latest)) {
              setIsPolling(false);
              setAwaitingWebhook(false);
              return;
            }
          }
        } catch {
          if (cancelled || !mountedRef.current) return;
          // Preserve last known status on temporary polling failures
          setPollWarning('Temporary connection issue while checking confirmation status. Retrying...');
        }
        scheduleNext();
      }, pollIntervalMs);
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [shouldPoll, order, fetchLatestOrder, maxPollAttempts, pollIntervalMs]);

  const handleManualRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setPollWarning('');
    try {
      const latest = await fetchLatestOrder();
      if (latest && mountedRef.current) {
        setOrder(latest);
        if (shouldStopOrderPolling(latest)) {
          setAwaitingWebhook(false);
          setIsPolling(false);
          setPollingTimedOut(false);
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setPollWarning(getCheckoutErrorMessage(err));
      }
    } finally {
      if (mountedRef.current) {
        setRefreshing(false);
      }
    }
  };

  const handleRetryPayment = async () => {
    if (!order || retryingRef.current || !isEligibleForOnlinePaymentRetry(order)) return;
    if (AMBIGUOUS_CODES.has(paymentErrorCode)) return;

    retryingRef.current = true;
    setRetryingPayment(true);
    setPaymentError('');
    setPaymentErrorCode(null);
    setModalDismissed(false);

    try {
      const rzpRes = await createRazorpayPaymentOrder({
        isAuthenticated,
        orderId: order.id,
        orderNumber: order.orderNumber,
        token: guestToken,
      });
      const rzpConfig = rzpRes.data;

      await openRazorpayCheckout({
        keyId: rzpConfig.keyId,
        razorpayOrderId: rzpConfig.razorpayOrderId,
        amountPaise: rzpConfig.amountPaise,
        currency: rzpConfig.currency,
        storeName: appConfig.storeName,
        orderNumber: rzpConfig.orderNumber,
        customer: order.customerSnapshot,
        onDismiss: () => {
          if (mountedRef.current) {
            setModalDismissed(true);
          }
        },
        onFailure: () => {
          if (mountedRef.current) {
            setPaymentError(
              'Payment was not completed. Check your order status or try again before your reservation expires.'
            );
          }
        },
        onSuccess: async (rzpResponse) => {
          try {
            const verifyRes = await verifyRazorpayPayment({
              isAuthenticated,
              orderId: order.id,
              orderNumber: order.orderNumber,
              token: guestToken,
              razorpayOrderId: rzpResponse.razorpay_order_id,
              razorpayPaymentId: rzpResponse.razorpay_payment_id,
              razorpaySignature: rzpResponse.razorpay_signature,
            });
            const verification = verifyRes.data || {};
            if (mountedRef.current) {
              setOrder((prev) => ({
                ...prev,
                orderStatus: verification.orderStatus || prev.orderStatus,
                paymentStatus: verification.paymentStatus || prev.paymentStatus,
                reservationStatus: verification.reservationStatus || prev.reservationStatus,
                needsManualReview:
                  typeof verification.needsManualReview === 'boolean'
                    ? verification.needsManualReview
                    : prev.needsManualReview,
              }));
              pollAttemptsRef.current = 0;
              setVerificationReceived(true);
              setAwaitingWebhook(Boolean(verification.awaitingWebhook));
              setPollingTimedOut(false);
            }
          } catch (verifyErr) {
            if (mountedRef.current) {
              setPaymentError(getCheckoutErrorMessage(verifyErr));
              setPaymentErrorCode(verifyErr?.code || null);
            }
          }
        },
      });
    } catch (err) {
      if (mountedRef.current) {
        setPaymentError(getCheckoutErrorMessage(err));
        setPaymentErrorCode(err?.code || null);
        // Refresh backend state after definite gateway failure (order may have been cancelled)
        if (err?.code === 'PAYMENT_GATEWAY_ERROR' || err?.code === 'RESERVATION_EXPIRED') {
          void handleManualRefresh();
        }
      }
    } finally {
      retryingRef.current = false;
      if (mountedRef.current) {
        setRetryingPayment(false);
      }
    }
  };

  if (isInitializing || loading) {
    return (
      <div className="store-container py-16">
        <LoadingState message="Loading order details..." />
      </div>
    );
  }

  if (missingToken && !order) {
    return (
      <div className="store-container py-16">
        <Card className="mx-auto max-w-lg text-center">
          <ShieldAlert className="mx-auto h-10 w-10 text-warning" aria-hidden="true" />
          <h1 className="mt-4 font-display text-3xl font-semibold text-ink">
            Order access unavailable in this tab
          </h1>
          <p className="mt-2 text-sm text-ink-muted">
            Guest order details require the access token issued in the original checkout browser
            tab and cannot be viewed using an order number alone. Please check your confirmation
            email or contact the store.
          </p>
          <div className="mt-6">
            <Link to="/products" className="text-sm font-medium text-accent hover:underline">
              Browse products
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  if (loadError && !order) {
    return (
      <div className="store-container py-16">
        <ErrorState
          title="Unable to load order"
          message={loadError}
          onRetry={handleManualRefresh}
        />
        <div className="mt-6 flex justify-center">
          <Link to="/products" className="text-sm font-medium text-accent hover:underline">
            Continue shopping
          </Link>
        </div>
      </div>
    );
  }

  if (!order) return null;

  const display = getOrderDisplayState(order, { verificationReceived });
  const isAmbiguous = AMBIGUOUS_CODES.has(paymentErrorCode);
  const canRetryPayment =
    isEligibleForOnlinePaymentRetry(order) &&
    !verificationReceived &&
    !isAmbiguous &&
    (isAuthenticated || Boolean(guestToken));

  const StatusIcon =
    display.tone === 'success'
      ? CheckCircle2
      : display.tone === 'danger'
        ? ShieldAlert
        : Clock;

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mx-auto max-w-3xl space-y-6">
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

          {navState.guestTokenWarning ? (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-md border border-warning/30 bg-warning-soft p-3 text-xs text-warning"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{navState.guestTokenWarning}</span>
            </div>
          ) : null}

          {modalDismissed && order.paymentStatus === 'PENDING' && order.orderStatus === 'PENDING_PAYMENT' ? (
            <div
              role="status"
              className="mt-4 rounded-md border border-border bg-subtle/60 p-3 text-xs text-ink-muted"
            >
              Payment checkout was closed before completion. Your order remains pending payment
              until the reservation expires.
            </div>
          ) : null}

          {paymentError ? (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-md border border-danger/25 bg-danger-soft/70 p-3 text-sm text-danger"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{paymentError}</span>
            </div>
          ) : null}

          {isPolling ? (
            <p className="mt-4 flex items-center gap-2 text-xs font-medium text-accent">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Waiting for final payment confirmation from our payment provider...
            </p>
          ) : null}

          {pollingTimedOut && order.paymentStatus === 'PENDING' ? (
            <div
              role="status"
              className="mt-4 rounded-md border border-warning/30 bg-warning-soft p-3 text-xs text-warning"
            >
              Confirmation is taking longer than expected. Do not pay again — check back shortly
              or contact the store with order number <strong>{order.orderNumber}</strong>.
            </div>
          ) : null}

          {pollWarning ? (
            <p role="status" className="mt-3 text-xs text-warning">
              {pollWarning}
            </p>
          ) : null}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            {canRetryPayment ? (
              <Button loading={retryingPayment} onClick={handleRetryPayment}>
                {order.paymentStatus === 'FAILED'
                  ? 'Retry Online Payment'
                  : 'Complete Online Payment'}
              </Button>
            ) : null}
            <Button variant="secondary" loading={refreshing} onClick={handleManualRefresh}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Check Order Status
            </Button>
            <OrderCancelSection
              order={order}
              onConfirmCancel={async (reason) => {
                if (isAuthenticated) {
                  await cancelMyOrder(order.id, reason);
                } else {
                  const activeToken = guestToken;
                  if (!activeToken) {
                    throw new Error('Guest access token is unavailable in this browser tab.');
                  }
                  await cancelGuestOrder({ orderNumber: order.orderNumber, token: activeToken, reason });
                }
                notify(`Order ${order.orderNumber} has been cancelled.`, { tone: 'info' });
                await handleManualRefresh();
              }}
              onAfterErrorRefresh={handleManualRefresh}
            />
          </div>
        </Card>

        <OrderSnapshotView order={order} />

        <div className="flex flex-wrap justify-between gap-3 text-sm">
          <Link
            to={isAuthenticated ? '/account/orders' : '/orders/lookup'}
            className="font-medium text-ink-muted hover:text-accent"
          >
            {isAuthenticated ? 'View all my orders' : 'Find guest order'}
          </Link>
          <Link to="/products" className="font-medium text-accent hover:underline">
            Continue shopping &rarr;
          </Link>
        </div>
      </div>
    </div>
  );
}
