import { useId } from 'react';
import { Minus, Plus } from 'lucide-react';
import { MAX_CART_QTY } from './guestCartStorage.js';

export function QuantityControl({
  value,
  onChange,
  min = 1,
  max = MAX_CART_QTY,
  disabled = false,
  label = 'Quantity',
}) {
  const inputId = useId();
  const safeMax = Math.max(min, Math.min(max, MAX_CART_QTY));
  const safeValue = Math.max(min, Math.min(value, safeMax));

  const handleDecrement = () => {
    if (disabled || value <= min) return;
    onChange(Math.max(min, value - 1));
  };

  const handleIncrement = () => {
    if (disabled || value >= safeMax) return;
    onChange(Math.min(safeMax, value + 1));
  };

  const handleInputChange = (e) => {
    const raw = e.target.value.trim();
    if (!raw) return;
    if (!/^\d+$/.test(raw)) return;
    const parsed = Number.parseInt(raw, 10);
    if (parsed < min) {
      onChange(min);
    } else if (parsed > safeMax) {
      onChange(safeMax);
    } else {
      onChange(parsed);
    }
  };

  return (
    <div className="inline-flex items-center rounded-md border border-border bg-surface">
      <button
        type="button"
        onClick={handleDecrement}
        disabled={disabled || value <= min}
        aria-label={`Decrease ${label.toLowerCase()}`}
        className="flex h-9 w-9 items-center justify-center rounded-l-md text-ink transition-colors hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <input
        id={inputId}
        type="text"
        inputMode="numeric"
        value={disabled && max === 0 ? 0 : value > safeMax ? value : safeValue}
        onChange={handleInputChange}
        disabled={disabled}
        aria-label={label}
        className="h-9 w-11 border-x border-border bg-transparent text-center text-sm font-medium text-ink focus:outline-none focus:ring-2 focus:ring-inset focus:ring-accent/30 disabled:opacity-50"
      />
      <button
        type="button"
        onClick={handleIncrement}
        disabled={disabled || value >= safeMax}
        aria-label={`Increase ${label.toLowerCase()}`}
        className="flex h-9 w-9 items-center justify-center rounded-r-md text-ink transition-colors hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
