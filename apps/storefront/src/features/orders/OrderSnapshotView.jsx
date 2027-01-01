import { MapPin } from 'lucide-react';
import { appConfig } from '../../lib/config.js';
import { formatInr } from '../../lib/format.js';
import {
  formatOrderDate,
  getOrderStatusMeta,
  getPaymentStatusMeta,
  getReservationStatusMeta,
} from '../checkout/orderStatus.js';
import { Badge, Card } from '../../components/ui/index.js';

function getRefundSummary(order) {
  const latestRefundStatus = Array.isArray(order?.payments)
    ? order.payments.find((p) => p?.refundStatus && p.refundStatus !== 'NONE')?.refundStatus
    : null;

  if (order?.paymentStatus === 'REFUNDED' || latestRefundStatus === 'PROCESSED') {
    return {
      tone: 'neutral',
      text: 'Refund completed according to the latest payment record.',
    };
  }
  if (
    order?.paymentStatus === 'REFUND_PENDING' ||
    ['REQUESTED', 'PROCESSING', 'UNKNOWN_PENDING_RECONCILIATION'].includes(latestRefundStatus)
  ) {
    return {
      tone: 'warning',
      text: 'Refund is pending review/processing. Refunds are not immediate — please contact the store with your order number if you need an update.',
    };
  }
  if (latestRefundStatus === 'FAILED') {
    return {
      tone: 'danger',
      text: 'A refund attempt requires store review. Please contact the shop with your order number.',
    };
  }
  return null;
}

/**
 * Renders an immutable backend order snapshot without referencing live catalog data
 * or exposing internal database/inventory/auth fields.
 */
export function OrderSnapshotView({ order }) {
  if (!order) return null;

  const orderMeta = getOrderStatusMeta(order.orderStatus);
  const paymentMeta = getPaymentStatusMeta(order.paymentStatus);
  const reservationMeta = getReservationStatusMeta(order.reservationStatus);
  const refundSummary = getRefundSummary(order);

  return (
    <div className="space-y-6">
      <Card>
        <h2 className="font-display text-2xl font-semibold text-ink">Order Details</h2>
        <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs text-ink-muted">Placed on</dt>
            <dd className="mt-1 font-medium text-ink">{formatOrderDate(order.createdAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-muted">Order status</dt>
            <dd className="mt-1">
              <Badge tone={orderMeta.tone}>{orderMeta.label}</Badge>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-ink-muted">Payment status</dt>
            <dd className="mt-1">
              <Badge tone={paymentMeta.tone}>{paymentMeta.label}</Badge>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-ink-muted">Inventory hold</dt>
            <dd className="mt-1">
              <Badge tone={reservationMeta.tone}>{reservationMeta.label}</Badge>
            </dd>
          </div>
        </dl>

        <dl className="mt-4 grid gap-4 border-t border-border pt-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-ink-muted">Payment method</dt>
            <dd className="font-medium text-ink">
              {order.paymentMethod === 'RAZORPAY' ? 'Online (Razorpay)' : 'Pay at Store'}
            </dd>
          </div>
          {order.cancelledReason ? (
            <div>
              <dt className="text-xs text-ink-muted">Cancellation reason</dt>
              <dd className="font-medium text-ink">{order.cancelledReason}</dd>
            </div>
          ) : null}
        </dl>

        {refundSummary ? (
          <div
            role="status"
            className={`mt-4 rounded-md border px-3.5 py-2.5 text-xs ${
              refundSummary.tone === 'warning'
                ? 'border-warning/30 bg-warning-soft text-warning'
                : refundSummary.tone === 'danger'
                  ? 'border-danger/25 bg-danger-soft/70 text-danger'
                  : 'border-border bg-subtle/60 text-ink-muted'
            }`}
          >
            {refundSummary.text}
          </div>
        ) : null}

        <ul className="mt-5 divide-y divide-border border-t border-border text-sm">
          {(order.items || []).map((item) => {
            const optionText = Object.entries(item.optionValues || {})
              .map(([k, v]) => `${k}: ${v}`)
              .join(' · ');
            return (
              <li key={item.variantId} className="flex items-start justify-between gap-4 py-3.5">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{item.name}</p>
                  <p className="text-xs text-ink-muted">
                    {optionText || item.variantLabel}
                    {item.sku ? ` · SKU: ${item.sku}` : ''}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    Qty {item.quantity} &times; {formatInr(item.unitPricePaise)}
                  </p>
                </div>
                <span className="shrink-0 font-medium text-ink">
                  {formatInr(item.lineTotalPaise)}
                </span>
              </li>
            );
          })}
        </ul>

        <dl className="mt-4 space-y-2 border-t border-border pt-4 text-sm">
          <div className="flex items-center justify-between text-ink-muted">
            <dt>Subtotal</dt>
            <dd>{formatInr(order.subtotalPaise)}</dd>
          </div>
          {order.taxSnapshot?.mode && order.taxSnapshot.mode !== 'NONE' ? (
            <div className="flex items-center justify-between text-ink-muted">
              <dt>
                {order.taxSnapshot.label}
                {order.taxSnapshot.mode === 'INCLUSIVE' ? ' (included)' : ''}
              </dt>
              <dd>{formatInr(order.taxPaise)}</dd>
            </div>
          ) : null}
          {order.discountPaise > 0 ? (
            <div className="flex items-center justify-between text-ink-muted">
              <dt>Discount</dt>
              <dd>&minus;{formatInr(order.discountPaise)}</dd>
            </div>
          ) : null}
          <div className="flex items-center justify-between border-t border-border pt-3 text-base font-semibold text-ink">
            <dt>Total</dt>
            <dd>{formatInr(order.totalPaise)}</dd>
          </div>
        </dl>
      </Card>

      <Card>
        <div className="flex items-start gap-2.5 text-sm text-ink-muted">
          <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <div>
            <p className="font-medium text-ink">Store Pickup Instructions</p>
            <p className="mt-1">{appConfig.pickupLabel}.</p>
            <p className="mt-1">
              Bring order number <strong>{order.orderNumber}</strong> when collecting from the shop
              counter.
            </p>
            {order.pickupNotes ? (
              <p className="mt-2 text-xs">
                <strong>Your notes:</strong> {order.pickupNotes}
              </p>
            ) : null}
          </div>
        </div>
      </Card>
    </div>
  );
}
