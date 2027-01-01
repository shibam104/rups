import { useId, useRef, useState } from 'react';
import { isEligibleForSelfCancel } from '../checkout/orderStatus.js';
import { getOrderActionErrorMessage } from './orderService.js';
import { Button, Dialog } from '../../components/ui/index.js';

export function OrderCancelSection({ order, onConfirmCancel, onAfterErrorRefresh = null }) {
  const reasonId = useId();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const submittingRef = useRef(false);

  if (!isEligibleForSelfCancel(order)) {
    return null;
  }

  const handleOpen = () => {
    setError('');
    setDialogOpen(true);
  };

  const handleClose = () => {
    if (submittingRef.current) return;
    setDialogOpen(false);
  };

  const handleConfirm = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      await onConfirmCancel(reason);
      setDialogOpen(false);
      setReason('');
    } catch (err) {
      setError(
        getOrderActionErrorMessage(err, 'Unable to cancel this order right now. Please try again.')
      );
      if (err?.status === 409 && typeof onAfterErrorRefresh === 'function') {
        void onAfterErrorRefresh();
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-danger hover:bg-danger-soft"
        onClick={handleOpen}
      >
        Cancel Order
      </Button>

      <Dialog
        open={dialogOpen}
        onClose={handleClose}
        title="Cancel this order?"
        description={`Order ${order.orderNumber} will be cancelled and its reserved stock will be released. Self-cancellation applies only to unpaid orders before they are ready for pickup.`}
      >
        <div className="space-y-4">
          <div>
            <label htmlFor={reasonId} className="mb-1.5 block text-sm font-medium text-ink">
              Reason (optional)
            </label>
            <textarea
              id={reasonId}
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={submitting}
              placeholder="Optional note for cancellation"
              className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:bg-subtle"
            />
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-md border border-danger/25 bg-danger-soft/70 px-3 py-2 text-xs text-danger"
            >
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={handleClose} disabled={submitting}>
              Keep Order
            </Button>
            <Button variant="danger" loading={submitting} onClick={handleConfirm}>
              Confirm Cancellation
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
