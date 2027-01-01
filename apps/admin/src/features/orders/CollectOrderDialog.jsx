import { useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog } from '../../components/ui/index.js';
import { formatINR } from '../../lib/format.js';
import { formatCatalogError } from '../catalog/catalogUtils.js';
import { STORE_TENDER_METHODS } from './orderConstants.js';

export function CollectOrderDialog({ open, order, needsTender, onSubmit, onClose }) {
  const tenderId = useId();

  const [collectedMethod, setCollectedMethod] = useState('CASH');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setCollectedMethod('CASH');
    setError('');
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, order?.id]);

  if (!order) return null;

  const handleConfirm = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    if (needsTender && !STORE_TENDER_METHODS.includes(collectedMethod)) {
      setError('Select a valid store payment tender method.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      await onSubmit(needsTender ? { collectedMethod } : {});
    } catch (err) {
      setError(
        formatCatalogError(
          err,
          'Could not complete pickup collection. Please refresh and verify order state.'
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
      title={needsTender ? 'Collect Payment & Complete Pickup' : 'Confirm Order Pickup'}
      description={`Order ${order.orderNumber}`}
      onClose={onClose}
      closeDisabled={submitting}
      maxWidthClass="max-w-md"
    >
      <form onSubmit={handleConfirm} noValidate className="space-y-4">
        <div className="rounded-md border border-border bg-canvas/70 p-3.5 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-ink-muted">
              {needsTender ? 'Amount Due (Authoritative Total)' : 'Order Total (Already Paid)'}
            </span>
            <span className="font-display text-2xl font-semibold text-ink">
              {formatINR(order.totalPaise)}
            </span>
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            {needsTender
              ? 'Recording collection commits reserved inventory and marks the order PAID & COLLECTED atomically.'
              : 'This online Razorpay order is already paid. Confirm handover to mark it COLLECTED.'}
          </p>
        </div>

        {needsTender ? (
          <div>
            <label htmlFor={tenderId} className="mb-1.5 block text-sm font-medium text-ink">
              Payment Tender Method
            </label>
            <select
              id={tenderId}
              value={collectedMethod}
              onChange={(e) => setCollectedMethod(e.target.value)}
              className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              {STORE_TENDER_METHODS.map((method) => (
                <option key={method} value={method}>
                  {method}
                </option>
              ))}
            </select>
          </div>
        ) : null}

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
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting
              ? 'Completing...'
              : needsTender
                ? `Collect ${formatINR(order.totalPaise)} & Hand Over`
                : 'Mark Collected'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
