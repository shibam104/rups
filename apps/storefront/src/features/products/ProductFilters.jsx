import { useEffect, useId, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { Button, Input } from '../../components/ui/index.js';
import { rupeesToPaise } from '../../lib/format.js';

function flattenCategories(nodes, depth = 0, acc = []) {
  for (const node of nodes || []) {
    acc.push({ slug: node.slug, name: node.name, depth });
    if (Array.isArray(node.children) && node.children.length > 0) {
      flattenCategories(node.children, depth + 1, acc);
    }
  }
  return acc;
}

function FilterControls({
  idPrefix,
  searchValue,
  onSearchChange,
  category,
  onCategoryChange,
  brand,
  onBrandChange,
  minDraft,
  onMinDraftChange,
  maxDraft,
  onMaxDraftChange,
  priceError,
  onApplyPrice,
  inStock,
  onInStockChange,
  onClear,
  flatCategories,
  brands,
  hasActiveFilters,
}) {
  const autoPrefix = useId();
  const prefix = idPrefix || autoPrefix;

  const searchId = `${prefix}-search`;
  const categoryId = `${prefix}-category`;
  const brandId = `${prefix}-brand`;
  const minPriceId = `${prefix}-min-price`;
  const maxPriceId = `${prefix}-max-price`;
  const inStockId = `${prefix}-in-stock`;
  const priceErrorId = `${prefix}-price-error`;

  return (
    <div className="space-y-6">
      <div>
        <label htmlFor={searchId} className="mb-1.5 block text-sm font-medium text-ink">
          Search
        </label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
            aria-hidden="true"
          />
          <input
            id={searchId}
            type="search"
            value={searchValue}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search products..."
            className="block w-full rounded-md border border-border bg-surface py-2.5 pl-9 pr-3 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
          />
        </div>
      </div>

      <div>
        <label htmlFor={categoryId} className="mb-1.5 block text-sm font-medium text-ink">
          Category
        </label>
        <select
          id={categoryId}
          value={category}
          onChange={(e) => onCategoryChange(e.target.value)}
          className="block w-full rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
        >
          <option value="">All Categories</option>
          {flatCategories.map((c) => (
            <option key={c.slug} value={c.slug}>
              {`${'— '.repeat(c.depth)}${c.name}`}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={brandId} className="mb-1.5 block text-sm font-medium text-ink">
          Brand
        </label>
        <select
          id={brandId}
          value={brand}
          onChange={(e) => onBrandChange(e.target.value)}
          className="block w-full rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
        >
          <option value="">All Brands</option>
          {brands.map((b) => (
            <option key={b.slug} value={b.slug}>
              {b.name}
            </option>
          ))}
        </select>
      </div>

      <form onSubmit={onApplyPrice} className="space-y-3" noValidate>
        <span className="block text-sm font-medium text-ink">Price Range (INR)</span>
        <div className="grid grid-cols-2 gap-2.5">
          <Input
            id={minPriceId}
            label="Min (₹)"
            type="text"
            inputMode="decimal"
            placeholder="0"
            value={minDraft}
            aria-describedby={priceError ? priceErrorId : undefined}
            onChange={(e) => onMinDraftChange(e.target.value)}
          />
          <Input
            id={maxPriceId}
            label="Max (₹)"
            type="text"
            inputMode="decimal"
            placeholder="5000"
            value={maxDraft}
            aria-describedby={priceError ? priceErrorId : undefined}
            onChange={(e) => onMaxDraftChange(e.target.value)}
          />
        </div>
        {priceError ? (
          <p id={priceErrorId} role="alert" className="text-xs text-danger">
            {priceError}
          </p>
        ) : null}
        <Button type="submit" variant="secondary" size="sm" className="w-full">
          Apply Price
        </Button>
      </form>

      <div className="border-t border-border pt-4">
        <label
          htmlFor={inStockId}
          className="flex cursor-pointer items-center gap-2.5 text-sm text-ink"
        >
          <input
            id={inStockId}
            type="checkbox"
            checked={inStock}
            onChange={(e) => onInStockChange(e.target.checked)}
            className="h-4 w-4 rounded border-border text-accent focus:ring-accent"
          />
          <span>In stock only</span>
        </label>
      </div>

      {hasActiveFilters ? (
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-center text-accent"
          onClick={onClear}
        >
          <X className="h-4 w-4" aria-hidden="true" />
          Clear all filters
        </Button>
      ) : null}
    </div>
  );
}

export function ProductFilters({
  searchValue,
  onSearchChange,
  category,
  onCategoryChange,
  brand,
  onBrandChange,
  minPriceRupees,
  maxPriceRupees,
  onPriceChange,
  inStock,
  onInStockChange,
  onClearAll,
  categories = [],
  brands = [],
  hasActiveFilters = false,
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [minDraft, setMinDraft] = useState(minPriceRupees || '');
  const [maxDraft, setMaxDraft] = useState(maxPriceRupees || '');
  const [priceError, setPriceError] = useState('');

  useEffect(() => {
    setMinDraft(minPriceRupees || '');
  }, [minPriceRupees]);

  useEffect(() => {
    setMaxDraft(maxPriceRupees || '');
  }, [maxPriceRupees]);

  const flatCategories = flattenCategories(categories);

  const handleApplyPrice = (e) => {
    e.preventDefault();
    const minPaise = rupeesToPaise(minDraft);
    const maxPaise = rupeesToPaise(maxDraft);
    if (minPaise === null || maxPaise === null) {
      setPriceError('Enter valid non-negative rupee amounts (up to 2 decimal places).');
      return;
    }
    if (minPaise !== undefined && maxPaise !== undefined && minPaise > maxPaise) {
      setPriceError('Minimum price cannot exceed maximum price.');
      return;
    }
    setPriceError('');
    onPriceChange(minDraft.trim(), maxDraft.trim());
  };

  const handleClear = () => {
    setMinDraft('');
    setMaxDraft('');
    setPriceError('');
    onClearAll();
  };

  const sharedProps = {
    searchValue,
    onSearchChange,
    category,
    onCategoryChange,
    brand,
    onBrandChange,
    minDraft,
    onMinDraftChange: setMinDraft,
    maxDraft,
    onMaxDraftChange: setMaxDraft,
    priceError,
    onApplyPrice: handleApplyPrice,
    inStock,
    onInStockChange,
    onClear: handleClear,
    flatCategories,
    brands,
    hasActiveFilters,
  };

  return (
    <aside aria-label="Product filters">
      {/* Mobile toggle */}
      <div className="lg:hidden">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-expanded={mobileOpen}
          aria-controls="mobile-filter-panel"
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          {mobileOpen ? 'Hide Filters' : 'Filters'}
        </Button>
        {mobileOpen ? (
          <div
            id="mobile-filter-panel"
            className="mt-4 rounded-lg border border-border bg-surface p-5 shadow-card"
          >
            <FilterControls idPrefix="mobile-filter" {...sharedProps} />
          </div>
        ) : null}
      </div>

      {/* Desktop sidebar */}
      <div className="hidden rounded-lg border border-border bg-surface p-5 shadow-card lg:block">
        <h2 className="mb-4 font-display text-xl font-semibold text-ink">Filter Products</h2>
        <FilterControls idPrefix="desktop-filter" {...sharedProps} />
      </div>
    </aside>
  );
}
