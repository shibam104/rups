import { PRODUCT_SORT_OPTIONS } from './productService.js';

export function ProductSort({ value, onChange }) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="product-sort" className="whitespace-nowrap text-sm text-ink-muted">
        Sort by
      </label>
      <select
        id="product-sort"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
      >
        {PRODUCT_SORT_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
