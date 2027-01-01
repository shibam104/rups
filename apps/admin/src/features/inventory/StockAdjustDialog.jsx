import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { Button, Dialog, Input } from '../../components/ui/index.js';
import { formatCatalogError } from '../catalog/catalogUtils.js';
import { formatCount } from '../../lib/format.js';
import {
  MANUAL_ADJUSTMENT_META,
  MANUAL_ADJUSTMENT_TYPES,
  computeProjectedStock,
  formatSignedDelta,
} from './inventoryConstants.js';

const POSITIVE_INT_RE = /^[1-9]\d*$/;

export function StockAdjustDialog({ open, variant, onSubmit, onClose }) {
  const typeId = useId();
  const qtyId = useId();
  const reasonId = useId();

  const [type, setType] = useState('RESTOCK');
  const [quantityInput, setQuantityInput] = useState('');
  const [reason, setReason] = useState('');
  const [step, setStep] = useState('edit'); // edit | confirm

  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open || !variant) return;
    setType(
      variant.stockQuantity === 0 && variant.reservedQuantity === 0
        ? 'INITIAL_STOCK'
        : 'RESTOCK'
    );
    setQuantityInput('');
    setReason('');
    setStep('edit');
    setFieldErrors({});
    setSubmitError('');
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, variant]);

  const parsedQty = useMemo(() => {
    const trimmed = quantityInput.trim();
    if (!POSITIVE_INT_RE.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }, [quantityInput]);

  const projection = useMemo(() => {
    if (!variant || parsedQty === null) return null;
    return computeProjectedStock({
      stockQuantity: variant.stockQuantity,
      reservedQuantity: variant.reservedQuantity,
      type,
      quantity: parsedQty,
    });
  }, [variant, type, parsedQty]);

  const handleReview = (e) => {
    e.preventDefault();
    const errors = {};
    const cleanReason = reason.trim();

    if (!MANUAL_ADJUSTMENT_TYPES.includes(type)) {
      errors.type = 'Select a supported adjustment type.';
    }
    if (parsedQty === null) {
      errors.quantity = 'Enter a positive whole number greater than 0.';
    }
    if (cleanReason.length < 2 || cleanReason.length > 500) {
      errors.reason = 'Reason must be between 2 and 500 characters.';
    }
    if (projection && !projection.valid) {
      errors.quantity = projection.warning;
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    setSubmitError('');
    setStep('confirm');
  };

  const handleConfirm = async () => {
    if (submittingRef.current || !variant || parsedQty === null) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError('');

    try {
      await onSubmit({
        variantId: variant.variantId,
        type,
        quantity: parsedQty,
        reason: reason.trim(),
      });
    } catch (err) {
      setSubmitError(
        formatCatalogError(
          err,
          'Stock adjustment failed. Current inventory may have changed concurrently.'
        )
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!variant) return null;

  const typeMeta = MANUAL_ADJUSTMENT_META[type];

  return (
    <Dialog
      open={open}
      title={step === 'confirm' ? 'Confirm Stock Adjustment' : 'Adjust Variant Stock'}
      description={`${variant.productName} · ${variant.label} (${variant.sku})`}
      onClose={onClose}
      closeDisabled={submitting}
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-4">
        {/* Current stock position */}
        <div className="grid grid-cols-3 gap-2 rounded-md border border-border bg-canvas/70 p-3 text-center text-xs">
          <div>
            <p className="text-ink-muted">On-Hand</p>
            <p className="mt-0.5 text-lg font-semibold text-ink">
              {formatCount(variant.stockQuantity)}
            </p>
          </div>
          <div>
            <p className="text-ink-muted">Reserved</p>
            <p className="mt-0.5 text-lg font-semibold text-ink">
              {formatCount(variant.reservedQuantity)}
            </p>
          </div>
          <div>
            <p className="text-ink-muted">Available</p>
            <p className="mt-0.5 text-lg font-semibold text-accent">
              {formatCount(variant.availableQuantity)}
            </p>
          </div>
        </div>

        {submitError ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs text-danger"
          >
            {submitError}
          </div>
        ) : null}

        {step === 'edit' ? (
          <form onSubmit={handleReview} noValidate className="space-y-4">
            <div>
              <label htmlFor={typeId} className="mb-1.5 block text-sm font-medium text-ink">
                Adjustment Type
              </label>
              <select
                id={typeId}
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                {MANUAL_ADJUSTMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {MANUAL_ADJUSTMENT_META[t].label} ({t})
                  </option>
                ))}
              </select>
              {typeMeta ? (
                <p className="mt-1 text-[11px] text-ink-muted">{typeMeta.description}</p>
              ) : null}
              {fieldErrors.type ? (
                <p className="mt-1 text-xs text-danger">{fieldErrors.type}</p>
              ) : null}
            </div>

            <Input
              id={qtyId}
              label="Quantity"
              type="text"
              inputMode="numeric"
              value={quantityInput}
              onChange={(e) => setQuantityInput(e.target.value)}
              placeholder="Positive integer, e.g. 10"
              error={fieldErrors.quantity}
              required
            />

            {projection ? (
              <div
                className={`rounded-md border px-3 py-2.5 text-xs ${
                  projection.valid
                    ? 'border-border bg-subtle/50 text-ink'
                    : 'border-danger/25 bg-danger-soft text-danger'
                }`}
              >
                {projection.valid ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      Expected change: {formatSignedDelta(projection.stockDelta)}
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-ink-muted">
                      On-hand {formatCount(variant.stockQuantity)}{' '}
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />{' '}
                      <strong className="text-ink">{formatCount(projection.nextStock)}</strong>
                      {' · '}Avail{' '}
                      <strong className="text-ink">{formatCount(projection.nextAvailable)}</strong>
                    </span>
                  </div>
                ) : (
                  <p className="flex items-start gap-1.5 font-medium">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{projection.warning}</span>
                  </p>
                )}
              </div>
            ) : null}

            <div>
              <label htmlFor={reasonId} className="mb-1.5 block text-sm font-medium text-ink">
                Reason / Audit Note <span className="text-danger">*</span>
              </label>
              <textarea
                id={reasonId}
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Received supplier batch PO-402 or damaged packaging write-off"
                className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              />
              {fieldErrors.reason ? (
                <p className="mt-1 text-xs text-danger">{fieldErrors.reason}</p>
              ) : (
                <p className="mt-1 text-[11px] text-ink-muted">
                  Recorded permanently in the append-only inventory ledger (2–500 chars).
                </p>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">Review Adjustment</Button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2 rounded-md border border-border bg-canvas/50 p-3.5 text-sm">
              <div className="flex justify-between gap-2">
                <span className="text-ink-muted">Adjustment Type</span>
                <span className="font-medium text-ink">
                  {typeMeta?.label} ({type})
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-ink-muted">Stock Delta</span>
                <span className="font-semibold text-ink">
                  {formatSignedDelta(projection?.stockDelta)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-ink-muted">Projected On-Hand</span>
                <span className="font-semibold text-ink">
                  {formatCount(variant.stockQuantity)} → {formatCount(projection?.nextStock)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-ink-muted">Projected Available</span>
                <span className="font-semibold text-ink">
                  {formatCount(variant.availableQuantity)} → {formatCount(projection?.nextAvailable)}
                </span>
              </div>
              <div className="border-t border-border pt-2">
                <p className="text-xs text-ink-muted">Reason</p>
                <p className="mt-0.5 text-xs text-ink">{reason.trim()}</p>
              </div>
            </div>

            <p className="text-xs text-ink-muted">
              This action writes an immutable ledger entry via the backend inventory service. Final
              stock checks run atomically inside a MongoDB transaction.
            </p>

            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
              <Button
                type="button"
                variant="secondary"
                disabled={submitting}
                onClick={() => setStep('edit')}
              >
                Back
              </Button>
              <Button type="button" disabled={submitting} onClick={handleConfirm}>
                {submitting ? 'Applying...' : 'Confirm & Apply'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
