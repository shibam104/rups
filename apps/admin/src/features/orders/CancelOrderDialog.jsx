import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button, Dialog } from '../../components/ui/index.js';
import { formatCatalogError } from '../catalog/catalogUtils.js';

export function CancelOrderDialog({ open, order, onSubmit, onClose }) {
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError('');
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, order?.id]);

  if (!order) return null;

  const isPaid = order.paymentStatus === 'PAID';

  const handleConfirm = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const cleanReason = reason.trim();
    if (cleanReason.length < 2 || cleanReason.length > 500) {
      setError('Cancellation reason must be between 2 and 500 characters.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      await onSubmit(cleanReason);
    } catch (err) {
      setError(
        formatCatalogError(
          err,
          'Could not cancel order. Please refresh and verify current order status.'
        )
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Cancel Order"
      description={`Order ${order.orderNumber}`}
      onClose={onClose}
      closeDisabled={submitting}
      maxWidthClass="max-w-md"
    >
      <form onSubmit={handleConfirm} noValidate className="space-y-4">
        <div
          className={`flex items-start gap-2.5 rounded-md border p-3 text-xs ${
            isPaid
              ? 'border-warning/30 bg-warning-soft text-warning'
              : 'border-border bg-canvas/70 text-ink-muted'
          }`}
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {isPaid ? (
            <p>
              This order is <strong>PAID</strong>. Cancelling sets payment status to{' '}
              <strong>REFUND_PENDING</strong> and does <strong>not</strong> issue an automatic refund
              or restock committed inventory.
            </p>
          ) : (
            <p>
              Cancelling this unpaid order sets payment status to <strong>VOID</strong> and releases
              any reserved inventory back to available stock.
            </p>
          )}
        </div>

        <div>
          <label htmlFor={reasonId} className="mb-1.5 block text-sm font-medium text-ink">
            Cancellation Reason <span className="text-danger">*</span>
          </label>
          <textarea
            id={reasonId}
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Customer requested cancellation or item damaged before pickup"
            className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs text-danger"
          >
            {error}
          </div>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Keep Order
          </Button>
          <Button type="submit" variant="danger" disabled={submitting}>
            {submitting ? 'Cancelling...' : 'Confirm Cancellation'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
