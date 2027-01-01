import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Package, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { isAdminRole } from '../features/auth/roles.js';
import { Badge, Button, Card, ConfirmDialog } from '../components/ui/index.js';
import { formatCount, formatINR } from '../lib/format.js';
import { formatCatalogError, formatOptionValuesSummary } from '../features/catalog/catalogUtils.js';
import {
  adminCancelOrder,
  advanceOrderStatus,
  collectOrder,
  getAdminOrderById,
  markNoShow,
} from '../features/orders/ordersService.js';
import {
  ORDER_STATUS_META,
  PAYMENT_RECORD_STATUS_META,
  PAYMENT_STATUS_META,
  REFUND_STATUS_META,
  RESERVATION_STATUS_META,
  canAdminCancelOrder,
  canAdminMarkNoShow,
  formatUtcDateTime,
  getAllowedFulfillmentTransitions,
  getCollectionEligibility,
  getPaymentMethodLabel,
  getStatusMeta,
} from '../features/orders/orderConstants.js';
import { CollectOrderDialog } from '../features/orders/CollectOrderDialog.jsx';
import { CancelOrderDialog } from '../features/orders/CancelOrderDialog.jsx';

export function OrderDetailPage() {
  const { orderId } = useParams();
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);

  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const [collectOpen, setCollectOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [confirmState, setConfirmState] = useState({
    open: false,
    kind: null, // status | no-show
    targetStatus: null,
    loading: false,
    error: '',
  });

  const abortRef = useRef(null);
  const seqRef = useRef(0);
  const actionLockRef = useRef(false);

  const loadOrder = useCallback(async () => {
    if (!orderId) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError('');
    setForbidden(false);

    try {
      const res = await getAdminOrderById(orderId, { signal: controller.signal });
      if (seq !== seqRef.current) return;
      setOrder(res.data || null);
      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        setForbidden(true);
        setError('You do not have permission to view this order.');
      } else {
        setError(formatCatalogError(err, 'Could not load order details.'));
      }
      setOrder(null);
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    loadOrder();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [loadOrder]);

  const handleConfirmAction = async () => {
    if (actionLockRef.current || !confirmState.kind || !order) return;
    actionLockRef.current = true;
    setConfirmState((prev) => ({ ...prev, loading: true, error: '' }));

    try {
      if (confirmState.kind === 'status' && confirmState.targetStatus) {
        await advanceOrderStatus(order.id, confirmState.targetStatus);
        setFeedback({
          type: 'success',
          text: `Order status updated to ${getStatusMeta(ORDER_STATUS_META, confirmState.targetStatus).label}.`,
        });
      } else if (confirmState.kind === 'no-show') {
        await markNoShow(order.id);
        setFeedback({
          type: 'success',
          text: 'Order marked EXPIRED (pickup no-show); reserved stock released.',
        });
      }
      setConfirmState({ open: false, kind: null, targetStatus: null, loading: false, error: '' });
      await loadOrder();
    } catch (err) {
      setConfirmState((prev) => ({
        ...prev,
        loading: false,
        error: formatCatalogError(err, 'Action could not be completed.'),
      }));
    } finally {
      actionLockRef.current = false;
    }
  };

  const handleCollectSubmit = async (body) => {
    const res = await collectOrder(order.id, body);
    const updated = res.data;
    setCollectOpen(false);
    setFeedback({
      type: 'success',
      text: body.collectedMethod
        ? `Collected ${formatINR(updated?.totalPaise ?? order.totalPaise)} via ${body.collectedMethod}. Order marked COLLECTED & PAID.`
        : 'Order handed over and marked COLLECTED.',
    });
    await loadOrder();
  };

  const handleCancelSubmit = async (reason) => {
    const res = await adminCancelOrder(order.id, reason);
    const updated = res.data;
    setCancelOpen(false);
    if (updated?.paymentStatus === 'REFUND_PENDING') {
      setFeedback({
        type: 'warning',
        text: 'Order cancelled with paymentStatus REFUND_PENDING. No automatic refund or restock was performed.',
      });
    } else {
      setFeedback({
        type: 'success',
        text: 'Order cancelled (paymentStatus VOID); reserved inventory released.',
      });
    }
    await loadOrder();
  };

  const allowedTransitions = getAllowedFulfillmentTransitions(order);
  const collection = getCollectionEligibility(order);
  const showCancel = canAdminCancelOrder(order, isAdmin);
  const showNoShow = canAdminMarkNoShow(order, isAdmin);

  const orderMeta = getStatusMeta(ORDER_STATUS_META, order?.orderStatus);
  const payMeta = getStatusMeta(PAYMENT_STATUS_META, order?.paymentStatus);
  const resMeta = getStatusMeta(RESERVATION_STATUS_META, order?.reservationStatus);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/orders"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-muted hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Orders</span>
        </Link>
        <Button type="button" variant="secondary" onClick={loadOrder} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      {feedback ? (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-md border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-success/25 bg-success-soft text-success'
              : feedback.type === 'warning'
                ? 'border-warning/30 bg-warning-soft text-warning'
                : 'border-danger/25 bg-danger-soft text-danger'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {loading ? (
        <Card>
          <div role="status" aria-live="polite" className="space-y-3 py-8">
            <div className="h-8 w-1/3 animate-pulse rounded bg-subtle" />
            <div className="h-28 w-full animate-pulse rounded bg-subtle" />
            <p className="text-xs text-ink-muted">Loading order details...</p>
          </div>
        </Card>
      ) : forbidden ? (
        <Card>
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
        </Card>
      ) : error || !order ? (
        <Card>
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <p className="font-medium">Order unavailable.</p>
            <p className="mt-1 text-xs">{error || 'Order not found.'}</p>
          </div>
        </Card>
      ) : (
        <>
          {order.needsManualReview ? (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3.5 text-sm text-danger"
            >
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">Manual Review Required</p>
                <p className="mt-0.5 text-xs">
                  This order has been flagged for payment, webhook, or refund reconciliation review.
                  Verify the authoritative status in Razorpay Dashboard before taking financial
                  action.
                </p>
              </div>
            </div>
          ) : null}

          <Card>
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                  In-Store Pickup Order
                </p>
                <h1 className="mt-1 font-mono text-2xl font-semibold text-ink sm:text-3xl">
                  {order.orderNumber}
                </h1>
                <p className="mt-1 text-xs text-ink-muted">
                  Placed {formatUtcDateTime(order.createdAt)} ·{' '}
                  {getPaymentMethodLabel(order.paymentMethod)} ·{' '}
                  {order.isGuestOrder ? 'Guest Checkout' : 'Registered Customer'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {allowedTransitions.map((nextStatus) => (
                  <Button
                    key={nextStatus}
                    type="button"
                    variant={nextStatus === 'READY_FOR_PICKUP' ? 'primary' : 'secondary'}
                    onClick={() =>
                      setConfirmState({
                        open: true,
                        kind: 'status',
                        targetStatus: nextStatus,
                        loading: false,
                        error: '',
                      })
                    }
                  >
                    {nextStatus === 'PACKING' ? 'Start Packing' : 'Mark Ready for Pickup'}
                  </Button>
                ))}

                {collection.eligible ? (
                  <Button type="button" onClick={() => setCollectOpen(true)}>
                    {collection.needsTender ? 'Collect & Hand Over' : 'Confirm Pickup'}
                  </Button>
                ) : null}

                {showNoShow ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      setConfirmState({
                        open: true,
                        kind: 'no-show',
                        targetStatus: null,
                        loading: false,
                        error: '',
                      })
                    }
                  >
                    Mark No-Show
                  </Button>
                ) : null}

                {showCancel ? (
                  <Button type="button" variant="danger" onClick={() => setCancelOpen(true)}>
                    Cancel Order
                  </Button>
                ) : null}
              </div>
            </div>

            {/* Distinct 3-dimension status strip */}
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <div className="rounded-md border border-border bg-canvas/50 p-3">
                <p className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                  Order Status
                </p>
                <div className="mt-1.5">
                  <Badge tone={orderMeta.tone}>{orderMeta.label}</Badge>
                </div>
              </div>
              <div className="rounded-md border border-border bg-canvas/50 p-3">
                <p className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                  Payment Status
                </p>
                <div className="mt-1.5">
                  <Badge tone={payMeta.tone}>{payMeta.label}</Badge>
                </div>
              </div>
              <div className="rounded-md border border-border bg-canvas/50 p-3">
                <p className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                  Reservation Status
                </p>
                <div className="mt-1.5">
                  <Badge tone={resMeta.tone}>{resMeta.label}</Badge>
                </div>
              </div>
            </div>
          </Card>

          <div className="grid gap-6 lg:grid-cols-3">
            {/* Immutable order items snapshot */}
            <Card className="lg:col-span-2">
              <div className="border-b border-border pb-3">
                <h2 className="font-display text-2xl font-semibold text-ink">
                  Order Items (Immutable Snapshot)
                </h2>
                <p className="mt-0.5 text-xs text-ink-muted">
                  Prices, names, and SKUs captured at checkout — never recalculated from live
                  catalog prices.
                </p>
              </div>

              <div className="mt-4 overflow-x-auto">
                <table className="min-w-full divide-y divide-border text-left text-sm">
                  <thead>
                    <tr className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                      <th className="py-2.5 pr-4">Item</th>
                      <th className="px-3 py-2.5">SKU</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                      <th className="px-3 py-2.5 text-right">Unit Price</th>
                      <th className="py-2.5 pl-3 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {(order.items || []).map((item, idx) => {
                      const optSummary = formatOptionValuesSummary(item.optionValues);
                      return (
                        <tr key={`${item.variantId}-${idx}`}>
                          <td className="py-3 pr-4">
                            <div className="flex items-center gap-3">
                              {item.imageUrl ? (
                                <img
                                  src={item.imageUrl}
                                  alt=""
                                  className="h-10 w-10 shrink-0 rounded border border-border object-cover"
                                />
                              ) : (
                                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded border border-border bg-subtle text-ink-muted">
                                  <Package className="h-4 w-4" aria-hidden="true" />
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="font-medium text-ink">{item.name}</p>
                                <p className="text-xs text-ink-muted">
                                  {item.variantLabel}
                                  {optSummary ? ` · ${optSummary}` : ''}
                                </p>
                                <p className="text-[11px] text-ink-muted">
                                  {item.brandName} · {item.categoryName}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 font-mono text-xs text-ink-muted">
                            {item.sku}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-right text-ink">
                            {formatCount(item.quantity)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-right text-ink-muted">
                            {formatINR(item.unitPricePaise)}
                          </td>
                          <td className="whitespace-nowrap py-3 pl-3 text-right font-medium text-ink">
                            {formatINR(item.lineTotalPaise)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <dl className="mt-5 ml-auto max-w-xs space-y-2 border-t border-border pt-4 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Subtotal</dt>
                  <dd className="font-medium text-ink">{formatINR(order.subtotalPaise)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">
                    {order.taxSnapshot?.label || 'Tax'}
                    {order.taxSnapshot?.rateBps
                      ? ` (${(order.taxSnapshot.rateBps / 100).toFixed(2)}% ${order.taxSnapshot.mode})`
                      : ''}
                  </dt>
                  <dd className="text-ink">{formatINR(order.taxPaise)}</dd>
                </div>
                {order.discountPaise > 0 ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-ink-muted">Discount</dt>
                    <dd className="text-success">-{formatINR(order.discountPaise)}</dd>
                  </div>
                ) : null}
                <div className="flex justify-between gap-4 border-t border-border pt-2 text-base font-semibold text-ink">
                  <dt>Order Total</dt>
                  <dd>{formatINR(order.totalPaise)}</dd>
                </div>
              </dl>
            </Card>

            {/* Customer & Pickup Metadata */}
            <Card className="space-y-4">
              <div className="border-b border-border pb-3">
                <h2 className="font-display text-2xl font-semibold text-ink">
                  Customer &amp; Pickup
                </h2>
              </div>

              <dl className="space-y-2.5 text-xs">
                <div>
                  <dt className="text-ink-muted">Name</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {order.customerSnapshot?.name || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Phone</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {order.customerSnapshot?.phone || '—'}
                  </dd>
                </div>
                {isAdmin ? (
                  <div>
                    <dt className="text-ink-muted">Email</dt>
                    <dd className="mt-0.5 font-medium text-ink break-all">
                      {order.customerSnapshot?.email || '—'}
                    </dd>
                  </div>
                ) : null}
                {order.pickupNotes ? (
                  <div>
                    <dt className="text-ink-muted">Pickup Notes</dt>
                    <dd className="mt-0.5 rounded bg-canvas/70 p-2 text-ink">
                      {order.pickupNotes}
                    </dd>
                  </div>
                ) : null}
                <div className="border-t border-border pt-2.5">
                  <dt className="text-ink-muted">Reservation Expires</dt>
                  <dd className="mt-0.5 text-ink">
                    {formatUtcDateTime(order.reservationExpiresAt)}
                  </dd>
                </div>
                {order.readyForPickupAt ? (
                  <div>
                    <dt className="text-ink-muted">Ready for Pickup At</dt>
                    <dd className="mt-0.5 text-ink">
                      {formatUtcDateTime(order.readyForPickupAt)}
                    </dd>
                  </div>
                ) : null}
                {order.collectedAt ? (
                  <div>
                    <dt className="text-ink-muted">Collected At</dt>
                    <dd className="mt-0.5 text-ink">{formatUtcDateTime(order.collectedAt)}</dd>
                  </div>
                ) : null}
                {order.cancelledReason ? (
                  <div className="border-t border-border pt-2.5">
                    <dt className="text-danger">Cancellation</dt>
                    <dd className="mt-0.5 text-ink">
                      {order.cancelledReason}
                      {order.cancelledBy ? ` (by ${order.cancelledBy})` : ''}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </Card>
          </div>

          {/* Payment & Refund History */}
          <Card>
            <div className="border-b border-border pb-4">
              <h2 className="font-display text-2xl font-semibold text-ink">
                Payments &amp; Refund Status
              </h2>
              <p className="mt-1 text-xs text-ink-muted">
                {isAdmin
                  ? 'Authoritative persisted payment records, Razorpay identifiers, reconciliation timestamps, and orphan payment liabilities. Online confirmation is webhook-authoritative; refund initiation controls are not part of this view.'
                  : 'Authoritative persisted payment records. Online Razorpay confirmation is strictly webhook-authoritative.'}
              </p>
            </div>

            {!order.payments || order.payments.length === 0 ? (
              <p className="py-8 text-center text-sm text-ink-muted">No payment records found.</p>
            ) : (
              <div className="mt-4 space-y-5">
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-border text-left text-xs">
                    <thead>
                      <tr className="font-medium uppercase tracking-wider text-ink-muted">
                        <th className="py-2.5 pr-3">Created</th>
                        <th className="px-3 py-2.5">Provider</th>
                        <th className="px-3 py-2.5">Method</th>
                        <th className="px-3 py-2.5 text-right">Amount</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5">Refund Status</th>
                        <th className="py-2.5 pl-3">Captured / Recorded By</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {order.payments.map((p) => {
                        const pMeta = getStatusMeta(PAYMENT_RECORD_STATUS_META, p.status);
                        const rMeta = getStatusMeta(REFUND_STATUS_META, p.refundStatus);
                        return (
                          <tr key={p.id}>
                            <td className="whitespace-nowrap py-3 pr-3 text-ink-muted">
                              {formatUtcDateTime(p.createdAt)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-3 font-medium text-ink">
                              {p.provider}
                            </td>
                            <td className="whitespace-nowrap px-3 py-3 text-ink">{p.method}</td>
                            <td className="whitespace-nowrap px-3 py-3 text-right font-medium text-ink">
                              {formatINR(p.amountPaise)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-3">
                              <Badge tone={pMeta.tone}>{pMeta.label}</Badge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-3">
                              <Badge tone={rMeta.tone}>{rMeta.label}</Badge>
                            </td>
                            <td className="whitespace-nowrap py-3 pl-3 text-ink-muted">
                              <p>{p.capturedAt ? formatUtcDateTime(p.capturedAt) : '—'}</p>
                              {p.recordedBy ? (
                                <p className="font-mono text-[10px]">By: {p.recordedBy}</p>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {isAdmin ? (
                  <section
                    aria-label="Provider and reconciliation metadata"
                    className="space-y-4 border-t border-border pt-4"
                  >
                    <div>
                      <h3 className="text-sm font-semibold text-ink">
                        Provider &amp; Reconciliation Details (Admin Only)
                      </h3>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        Read-only correlation identifiers, refund reconciliation timestamps, and
                        orphan payment records.
                      </p>
                    </div>

                    {order.payments.map((p) => {
                      const orphanIds = Array.isArray(p.orphanProviderOrderIds)
                        ? p.orphanProviderOrderIds
                        : [];
                      const orphanDetails = Array.isArray(p.orphanPaymentDetails)
                        ? p.orphanPaymentDetails
                        : [];
                      return (
                        <div
                          key={`meta-${p.id}`}
                          className="space-y-3 rounded-md border border-border bg-canvas/50 p-3.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                            <span className="font-medium text-ink">
                              {p.provider} · Record <span className="font-mono">{p.id}</span>
                            </span>
                            <span className="text-ink-muted">
                              Initiation: {p.initiationStatus || 'Unavailable'} (Attempts:{' '}
                              {formatCount(p.initiationAttemptCount ?? 0)})
                            </span>
                          </div>

                          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            <div>
                              <dt className="text-ink-muted">Razorpay Order ID</dt>
                              <dd className="mt-0.5 font-mono text-ink break-all">
                                {p.razorpayOrderId || '—'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-ink-muted">Razorpay Payment ID</dt>
                              <dd className="mt-0.5 font-mono text-ink break-all">
                                {p.razorpayPaymentId || '—'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-ink-muted">Razorpay Refund ID</dt>
                              <dd className="mt-0.5 font-mono text-ink break-all">
                                {p.razorpayRefundId || '—'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-ink-muted">Reconciliation Last Checked</dt>
                              <dd className="mt-0.5 text-ink">
                                {formatUtcDateTime(p.reconciliationLastCheckedAt)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-ink-muted">Refund Last Checked</dt>
                              <dd className="mt-0.5 text-ink">
                                {formatUtcDateTime(p.refundLastCheckedAt)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-ink-muted">Refund Processed At</dt>
                              <dd className="mt-0.5 text-ink">
                                {formatUtcDateTime(p.refundProcessedAt)}
                              </dd>
                            </div>
                            {p.refundRequestedAt ? (
                              <div>
                                <dt className="text-ink-muted">Refund Requested At</dt>
                                <dd className="mt-0.5 text-ink">
                                  {formatUtcDateTime(p.refundRequestedAt)}
                                </dd>
                              </div>
                            ) : null}
                            {p.refundAttemptCount > 0 ? (
                              <div>
                                <dt className="text-ink-muted">Refund Attempts</dt>
                                <dd className="mt-0.5 text-ink">
                                  {formatCount(p.refundAttemptCount)}
                                </dd>
                              </div>
                            ) : null}
                            {p.refundReason ? (
                              <div>
                                <dt className="text-ink-muted">Refund Reason</dt>
                                <dd className="mt-0.5 text-ink">{p.refundReason}</dd>
                              </div>
                            ) : null}
                            {p.refundFailureReason ? (
                              <div className="sm:col-span-2 lg:col-span-3">
                                <dt className="text-danger">Refund Failure / Reconciliation Note</dt>
                                <dd className="mt-0.5 text-danger">{p.refundFailureReason}</dd>
                              </div>
                            ) : null}
                            {p.initiationLastError ? (
                              <div className="sm:col-span-2 lg:col-span-3">
                                <dt className="text-danger">Initiation Error</dt>
                                <dd className="mt-0.5 text-danger">{p.initiationLastError}</dd>
                              </div>
                            ) : null}
                            {p.failureCode || p.failureDescription ? (
                              <div className="sm:col-span-2 lg:col-span-3">
                                <dt className="text-danger">Payment Failure</dt>
                                <dd className="mt-0.5 text-danger">
                                  {[p.failureCode, p.failureDescription].filter(Boolean).join(': ')}
                                </dd>
                              </div>
                            ) : null}
                          </dl>

                          <div className="border-t border-border pt-3">
                            <p className="font-medium text-ink">Orphan Provider Activity</p>
                            {orphanIds.length === 0 && orphanDetails.length === 0 ? (
                              <p className="mt-1 text-ink-muted">
                                No orphan provider orders or captured orphan payments recorded.
                              </p>
                            ) : (
                              <div className="mt-2 space-y-2">
                                {orphanIds.length > 0 ? (
                                  <div>
                                    <p className="text-ink-muted">Orphan Provider Order IDs:</p>
                                    <div className="mt-1 flex flex-wrap gap-1.5">
                                      {orphanIds.map((oid) => (
                                        <span
                                          key={oid}
                                          className="rounded border border-border bg-subtle px-2 py-0.5 font-mono text-[11px] text-ink"
                                        >
                                          {oid}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                ) : null}
                                {orphanDetails.length > 0 ? (
                                  <div className="overflow-x-auto">
                                    <table className="min-w-full divide-y divide-border text-left text-[11px]">
                                      <thead>
                                        <tr className="font-medium uppercase tracking-wider text-ink-muted">
                                          <th className="py-2 pr-3">Orphan Order / Payment</th>
                                          <th className="px-2 py-2 text-right">Amount</th>
                                          <th className="px-2 py-2">Refund Status</th>
                                          <th className="px-2 py-2">Refund ID</th>
                                          <th className="py-2 pl-2">Refund Timestamps / Note</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-border">
                                        {orphanDetails.map((op) => {
                                          const orMeta = getStatusMeta(
                                            REFUND_STATUS_META,
                                            op.refundStatus
                                          );
                                          return (
                                            <tr key={`${op.razorpayOrderId}-${op.razorpayPaymentId}`}>
                                              <td className="py-2 pr-3 font-mono text-ink">
                                                <div>{op.razorpayOrderId}</div>
                                                <div className="text-ink-muted">
                                                  {op.razorpayPaymentId}
                                                </div>
                                              </td>
                                              <td className="whitespace-nowrap px-2 py-2 text-right font-medium text-ink">
                                                {formatINR(op.amountPaise)}
                                              </td>
                                              <td className="whitespace-nowrap px-2 py-2">
                                                <Badge tone={orMeta.tone}>{orMeta.label}</Badge>
                                              </td>
                                              <td className="whitespace-nowrap px-2 py-2 font-mono text-ink">
                                                {op.razorpayRefundId || '—'}
                                              </td>
                                              <td className="py-2 pl-2 text-ink-muted">
                                                <div>
                                                  Checked: {formatUtcDateTime(op.refundLastCheckedAt)}
                                                </div>
                                                {op.refundProcessedAt ? (
                                                  <div>
                                                    Processed:{' '}
                                                    {formatUtcDateTime(op.refundProcessedAt)}
                                                  </div>
                                                ) : null}
                                                {op.refundFailureReason ? (
                                                  <div className="text-danger">
                                                    {op.refundFailureReason}
                                                  </div>
                                                ) : null}
                                              </td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                ) : null}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </section>
                ) : null}
              </div>
            )}
          </Card>

          <CollectOrderDialog
            open={collectOpen}
            order={order}
            needsTender={collection.needsTender}
            onSubmit={handleCollectSubmit}
            onClose={() => setCollectOpen(false)}
          />

          {isAdmin ? (
            <CancelOrderDialog
              open={cancelOpen}
              order={order}
              onSubmit={handleCancelSubmit}
              onClose={() => setCancelOpen(false)}
            />
          ) : null}

          <ConfirmDialog
            open={confirmState.open}
            title={
              confirmState.kind === 'no-show'
                ? 'Mark Order as No-Show'
                : confirmState.targetStatus === 'PACKING'
                  ? 'Start Packing Order'
                  : 'Mark Ready for Pickup'
            }
            message={
              confirmState.kind === 'no-show'
                ? `Mark unpaid order ${order.orderNumber} as EXPIRED (pickup no-show)? Reserved inventory will be released back to stock.`
                : confirmState.targetStatus === 'PACKING'
                  ? `Transition order ${order.orderNumber} to PACKING?`
                  : `Mark order ${order.orderNumber} READY_FOR_PICKUP? Payment status will NOT change automatically.`
            }
            confirmLabel={
              confirmState.kind === 'no-show'
                ? 'Mark No-Show'
                : confirmState.targetStatus === 'PACKING'
                  ? 'Start Packing'
                  : 'Mark Ready'
            }
            confirmVariant={confirmState.kind === 'no-show' ? 'danger' : 'primary'}
            loading={confirmState.loading}
            error={confirmState.error}
            onConfirm={handleConfirmAction}
            onClose={() =>
              setConfirmState({ open: false, kind: null, targetStatus: null, loading: false, error: '' })
            }
          />
        </>
      )}
    </div>
  );
}
