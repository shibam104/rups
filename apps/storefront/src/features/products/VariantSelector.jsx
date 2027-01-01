import { Check } from 'lucide-react';
import { formatInr } from '../../lib/format.js';
import { Badge } from '../../components/ui/index.js';

function findExactVariant(variants, optionNames, selectionMap) {
  return (
    variants.find((v) =>
      optionNames.every((name) => (v.optionValues?.[name] || '') === selectionMap[name])
    ) || null
  );
}

function getSwatchForOptionValue(variants, optionName, value) {
  const match = variants.find(
    (v) => v.optionValues?.[optionName] === value && v.swatchHex
  );
  return match?.swatchHex || null;
}

/**
 * Backend-authoritative variant selector.
 * - Strictly uses backend `optionNames`, `variants[]`, `swatchHex`, `availableQuantity`, `inStock`.
 * - Never invents variant combinations.
 * - Never allows selecting an unavailable / out-of-stock variant.
 */
export function VariantSelector({ product, selectedVariant, onSelectVariant }) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  const optionNames = Array.isArray(product?.optionNames) ? product.optionNames : [];

  if (variants.length === 0) {
    return (
      <div className="rounded-md border border-danger/25 bg-danger-soft/60 p-4 text-sm text-danger">
        This product is currently unavailable.
      </div>
    );
  }

  const handleOptionClick = (optionName, value) => {
    const currentValues = selectedVariant?.optionValues || {};
    const candidateSelection = { ...currentValues, [optionName]: value };

    // 1. Prefer exact available match with all currently chosen options
    const exact = findExactVariant(variants, optionNames, candidateSelection);
    if (exact && exact.inStock) {
      onSelectVariant(exact);
      return;
    }

    // 2. Otherwise pick the first available variant containing the clicked option value
    const fallback = variants.find(
      (v) => v.optionValues?.[optionName] === value && v.inStock
    );
    if (fallback) {
      onSelectVariant(fallback);
    }
  };

  const hasDiscount =
    selectedVariant &&
    Number.isInteger(selectedVariant.mrpPaise) &&
    selectedVariant.mrpPaise > selectedVariant.pricePaise;

  return (
    <div className="space-y-6">
      {/* Selected variant price & stock summary */}
      {selectedVariant ? (
        <div className="space-y-2 border-b border-border pb-5">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-2xl font-semibold text-ink">
              {formatInr(selectedVariant.pricePaise)}
            </span>
            {hasDiscount ? (
              <span className="text-base text-ink-muted line-through">
                {formatInr(selectedVariant.mrpPaise)}
              </span>
            ) : null}
            <span className="text-xs text-ink-muted">INR &middot; Inclusive display per store</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={selectedVariant.inStock ? 'success' : 'danger'}>
              {selectedVariant.inStock
                ? `${selectedVariant.availableQuantity} available for pickup`
                : 'Out of stock'}
            </Badge>
            {product.hasVariants ? (
              <span className="text-xs text-ink-muted">Selected: {selectedVariant.label}</span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-warning/30 bg-warning-soft/70 p-3 text-sm text-warning">
          Please choose an available option to view its price and stock.
        </div>
      )}

      {/* Multi-option controls strictly derived from backend optionNames + variants */}
      {product.hasVariants && optionNames.length > 0 ? (
        <div className="space-y-5">
          {optionNames.map((optionName) => {
            const uniqueValues = Array.from(
              new Set(variants.map((v) => v.optionValues?.[optionName]).filter(Boolean))
            );
            const activeValue = selectedVariant?.optionValues?.[optionName] || '';

            return (
              <fieldset key={optionName}>
                <legend className="mb-2.5 text-sm font-medium text-ink">
                  {optionName}
                  {activeValue ? (
                    <span className="ml-2 font-normal text-ink-muted">{activeValue}</span>
                  ) : null}
                </legend>
                <div className="flex flex-wrap gap-2">
                  {uniqueValues.map((value) => {
                    const isSelected = activeValue === value;
                    const exactCandidate = findExactVariant(variants, optionNames, {
                      ...(selectedVariant?.optionValues || {}),
                      [optionName]: value,
                    });
                    const anyAvailableForValue = variants.some(
                      (v) => v.optionValues?.[optionName] === value && v.inStock
                    );
                    const isDisabled = !anyAvailableForValue;
                    const unavailableWithCurrent =
                      !isDisabled && exactCandidate && !exactCandidate.inStock;
                    const swatchHex = getSwatchForOptionValue(variants, optionName, value);

                    return (
                      <button
                        key={value}
                        type="button"
                        disabled={isDisabled}
                        aria-pressed={isSelected}
                        onClick={() => handleOptionClick(optionName, value)}
                        className={`inline-flex items-center gap-2 rounded-md border px-3.5 py-2 text-sm transition-colors ${
                          isSelected
                            ? 'border-accent bg-accent-soft font-medium text-ink'
                            : isDisabled
                              ? 'cursor-not-allowed border-border bg-subtle/60 text-ink-muted/60 line-through'
                              : unavailableWithCurrent
                                ? 'border-dashed border-border bg-surface text-ink-muted hover:border-ink-muted'
                                : 'border-border bg-surface text-ink hover:border-accent'
                        }`}
                      >
                        {swatchHex ? (
                          <span
                            className="h-4 w-4 rounded-full border border-ink/20"
                            style={{ backgroundColor: swatchHex }}
                            aria-hidden="true"
                          />
                        ) : null}
                        <span>{value}</span>
                        {isSelected ? (
                          <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        ) : null}
                        {isDisabled ? (
                          <span className="sr-only"> (Unavailable)</span>
                        ) : unavailableWithCurrent ? (
                          <span className="sr-only"> (Switches to available combination)</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
