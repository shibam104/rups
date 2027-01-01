import { useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, Input } from '../../components/ui/index.js';
import {
  SKU_RE,
  buildOptionComboKey,
  formatCatalogError,
  paiseToRupeesInput,
  rupeesToPaise,
  validateSwatchHex,
} from './catalogUtils.js';
import { ImageRefListEditor } from './ImageRefListEditor.jsx';

export function VariantFormDialog({
  open,
  mode = 'create',
  product,
  variant = null,
  existingVariants = [],
  onSubmit,
  onClose,
}) {
  const skuId = useId();
  const labelId = useId();
  const priceId = useId();
  const mrpId = useId();
  const thresholdId = useId();
  const swatchId = useId();
  const activeId = useId();

  const optionNames = product?.hasVariants ? product.optionNames || [] : [];

  const [sku, setSku] = useState('');
  const [label, setLabel] = useState('');
  const [optionValues, setOptionValues] = useState({});
  const [swatchHex, setSwatchHex] = useState('');
  const [priceInr, setPriceInr] = useState('');
  const [mrpInr, setMrpInr] = useState('');
  const [lowStockThreshold, setLowStockThreshold] = useState('5');
  const [isActive, setIsActive] = useState(true);
  const [images, setImages] = useState([]);

  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && variant) {
      setSku(variant.sku || '');
      setLabel(variant.label || '');
      setOptionValues(variant.optionValues ? { ...variant.optionValues } : {});
      setSwatchHex(variant.swatchHex || '');
      setPriceInr(paiseToRupeesInput(variant.pricePaise));
      setMrpInr(variant.mrpPaise !== null && variant.mrpPaise !== undefined ? paiseToRupeesInput(variant.mrpPaise) : '');
      setLowStockThreshold(String(variant.lowStockThreshold ?? 5));
      setIsActive(Boolean(variant.isActive));
      setImages(Array.isArray(variant.images) ? variant.images : []);
    } else {
      setSku('');
      setLabel('');
      setOptionValues({});
      setSwatchHex('');
      setPriceInr('');
      setMrpInr('');
      setLowStockThreshold('5');
      setIsActive(true);
      setImages([]);
    }
    setFieldErrors({});
    setSubmitError('');
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, mode, variant]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const errors = {};
    const cleanSku = sku.trim().toUpperCase();
    const cleanLabel = label.trim();
    const priceCheck = rupeesToPaise(priceInr);
    const mrpCheck = rupeesToPaise(mrpInr, { required: false });
    const parsedThreshold = Number(lowStockThreshold);
    const swatchCheck = validateSwatchHex(swatchHex);

    if (!SKU_RE.test(cleanSku) || cleanSku.length < 2 || cleanSku.length > 64) {
      errors.sku = 'SKU must contain uppercase letters, numbers, hyphens, or underscores (2–64 chars).';
    }
    if (!cleanLabel || cleanLabel.length > 120) {
      errors.label = 'Label is required (1–120 chars).';
    }
    if (priceCheck.error) {
      errors.priceInr = priceCheck.error;
    }
    if (mrpCheck.error) {
      errors.mrpInr = mrpCheck.error;
    } else if (
      priceCheck.paise !== null &&
      mrpCheck.paise !== null &&
      mrpCheck.paise < priceCheck.paise
    ) {
      errors.mrpInr = 'MRP must be greater than or equal to selling price.';
    }
    if (
      lowStockThreshold.trim() === '' ||
      !Number.isInteger(parsedThreshold) ||
      parsedThreshold < 0 ||
      parsedThreshold > 100000
    ) {
      errors.lowStockThreshold = 'Low-stock threshold must be an integer between 0 and 100,000.';
    }
    if (swatchCheck.error) {
      errors.swatchHex = swatchCheck.error;
    }

    const nextOptionValues = {};
    if (optionNames.length > 0) {
      for (const optName of optionNames) {
        const val = String(optionValues?.[optName] ?? '').trim();
        if (!val) {
          errors[`opt_${optName}`] = `${optName} is required.`;
        } else {
          nextOptionValues[optName] = val;
        }
      }

      if (Object.keys(nextOptionValues).length === optionNames.length) {
        const candidateKey = buildOptionComboKey(optionNames, nextOptionValues);
        const duplicate = existingVariants.find(
          (v) =>
            v.id !== variant?.id &&
            buildOptionComboKey(optionNames, v.optionValues || {}) === candidateKey
        );
        if (duplicate) {
          errors.optionCombo = `Option combination already exists on SKU ${duplicate.sku}.`;
        }
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    // Explicitly omit stockQuantity / reservedQuantity (managed strictly via Inventory APIs)
    const payload = {
      sku: cleanSku,
      label: cleanLabel,
      optionValues: optionNames.length > 0 ? nextOptionValues : {},
      swatchHex: swatchCheck.value,
      pricePaise: priceCheck.paise,
      mrpPaise: mrpCheck.paise,
      lowStockThreshold: parsedThreshold,
      isActive,
      images,
    };

    setFieldErrors({});
    setSubmitError('');
    setSubmitting(true);
    submittingRef.current = true;
    try {
      await onSubmit(payload);
    } catch (err) {
      setSubmitError(formatCatalogError(err, 'Could not save variant.'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={mode === 'edit' ? `Edit Variant (${variant?.sku || ''})` : 'Add Product Variant'}
      description="Prices are entered in INR and converted strictly to integer paise. Stock and reserved quantities cannot be modified here."
      onClose={onClose}
      closeDisabled={submitting}
      maxWidthClass="max-w-xl"
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {submitError ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs text-danger"
          >
            {submitError}
          </div>
        ) : null}

        <div className="rounded-md border border-border bg-subtle/60 px-3 py-2 text-[11px] text-ink-muted">
          Inventory quantities (on-hand stock &amp; reserved units) are read-only in Catalog and
          must be adjusted through Inventory Management (Phase 5D).
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            id={skuId}
            label="SKU"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            placeholder="e.g. LPK-BERRY-02"
            error={fieldErrors.sku}
            required
          />
          <Input
            id={labelId}
            label="Display Label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Berry Rose / 4g"
            error={fieldErrors.label}
            required
          />
        </div>

        {optionNames.length > 0 ? (
          <div className="space-y-2 rounded-md border border-border bg-canvas/50 p-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              Option Values
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {optionNames.map((optName) => (
                <Input
                  key={optName}
                  id={`variant-opt-${optName}`}
                  label={optName}
                  value={optionValues[optName] || ''}
                  onChange={(e) =>
                    setOptionValues((prev) => ({ ...prev, [optName]: e.target.value }))
                  }
                  error={fieldErrors[`opt_${optName}`]}
                  required
                />
              ))}
            </div>
            {fieldErrors.optionCombo ? (
              <p role="alert" className="text-xs text-danger">
                {fieldErrors.optionCombo}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            id={priceId}
            label="Selling Price (INR)"
            type="text"
            inputMode="decimal"
            value={priceInr}
            onChange={(e) => setPriceInr(e.target.value)}
            placeholder="599.00"
            error={fieldErrors.priceInr}
            required
          />
          <Input
            id={mrpId}
            label="MRP (INR, optional)"
            type="text"
            inputMode="decimal"
            value={mrpInr}
            onChange={(e) => setMrpInr(e.target.value)}
            placeholder="699.00"
            error={fieldErrors.mrpInr}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            id={thresholdId}
            label="Low-Stock Threshold"
            type="number"
            min="0"
            value={lowStockThreshold}
            onChange={(e) => setLowStockThreshold(e.target.value)}
            error={fieldErrors.lowStockThreshold}
          />
          <div className="space-y-1.5">
            <Input
              id={swatchId}
              label="Swatch Hex (optional)"
              value={swatchHex}
              onChange={(e) => setSwatchHex(e.target.value)}
              placeholder="#9C4A52"
              error={fieldErrors.swatchHex}
            />
            {/^#[0-9A-Fa-f]{6}$/.test(swatchHex.trim()) ? (
              <div className="flex items-center gap-2 text-xs text-ink-muted">
                <span
                  className="inline-block h-4 w-4 rounded-full border border-border"
                  style={{ backgroundColor: swatchHex.trim() }}
                  aria-hidden="true"
                />
                <span>Swatch preview</span>
              </div>
            ) : null}
          </div>
        </div>

        <label htmlFor={activeId} className="flex items-center gap-2.5 text-sm text-ink">
          <input
            id={activeId}
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
            className="h-4 w-4 rounded border-border text-accent focus:ring-accent"
          />
          <span>Active</span>
        </label>

        <ImageRefListEditor
          images={images}
          onChange={setImages}
          maxItems={10}
          label="Variant Images"
          purpose="products"
        />

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Saving...' : mode === 'edit' ? 'Save Variant' : 'Add Variant'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
