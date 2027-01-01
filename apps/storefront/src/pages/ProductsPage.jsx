import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SearchX, X } from 'lucide-react';
import { useDebounce } from '../hooks/useDebounce.js';
import { useAsync } from '../hooks/useAsync.js';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import { rupeesToPaise } from '../lib/format.js';
import { listProducts, VALID_SORT_VALUES } from '../features/products/productService.js';
import { listCategories } from '../features/categories/categoryService.js';
import { listBrands } from '../features/brands/brandService.js';
import { ProductGrid } from '../features/products/ProductGrid.jsx';
import { ProductFilters } from '../features/products/ProductFilters.jsx';
import { ProductSort } from '../features/products/ProductSort.jsx';
import { Pagination } from '../features/products/Pagination.jsx';
import { EmptyState, ErrorState } from '../components/ui/index.js';

const PAGE_LIMIT = 12;

export function ProductsPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const urlQuery = searchParams.get('q') || '';
  const category = searchParams.get('category') || '';
  const brand = searchParams.get('brand') || '';
  const minPriceRupees = searchParams.get('minPrice') || '';
  const maxPriceRupees = searchParams.get('maxPrice') || '';
  const inStock = searchParams.get('inStock') === 'true';
  const rawSort = searchParams.get('sort') || 'newest';
  const sort = VALID_SORT_VALUES.has(rawSort) ? rawSort : 'newest';
  const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;

  const [searchInput, setSearchInput] = useState(urlQuery);
  const debouncedSearch = useDebounce(searchInput, 300);

  const [state, setState] = useState({
    loading: true,
    items: [],
    pagination: null,
    error: null,
  });
  const [reloadTick, setReloadTick] = useState(0);
  const reqSeqRef = useRef(0);

  const categoriesState = useAsync(
    (signal) => listCategories({ format: 'tree' }, signal).then((r) => r.data || []),
    []
  );
  const brandsState = useAsync(
    (signal) => listBrands({}, signal).then((r) => r.data || []),
    []
  );

  // Keep search input synchronized when user navigates via links or back/forward
  useEffect(() => {
    setSearchInput(urlQuery);
  }, [urlQuery]);

  const updateParams = useCallback(
    (updates, { resetPage = true } = {}) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(updates)) {
          if (value === undefined || value === null || value === '' || value === false) {
            next.delete(key);
          } else {
            next.set(key, String(value));
          }
        }
        if (resetPage) {
          next.delete('page');
        }
        return next;
      });
    },
    [setSearchParams]
  );

  // Push debounced search query to URL params and reset pagination to page 1
  useEffect(() => {
    const trimmed = debouncedSearch.trim();
    if (trimmed !== urlQuery) {
      updateParams({ q: trimmed }, { resetPage: true });
    }
  }, [debouncedSearch, urlQuery, updateParams]);

  // Fetch products from server with AbortController + monotonic sequence guard
  useEffect(() => {
    const controller = new AbortController();
    const seq = reqSeqRef.current + 1;
    reqSeqRef.current = seq;

    const minPaise = rupeesToPaise(minPriceRupees);
    const maxPaise = rupeesToPaise(maxPriceRupees);

    setState((prev) => ({ ...prev, loading: true, error: null }));

    listProducts(
      {
        q: urlQuery || undefined,
        category: category || undefined,
        brand: brand || undefined,
        minPrice: Number.isInteger(minPaise) ? minPaise : undefined,
        maxPrice: Number.isInteger(maxPaise) ? maxPaise : undefined,
        inStock: inStock || undefined,
        sort,
        page,
        limit: PAGE_LIMIT,
      },
      controller.signal
    )
      .then((res) => {
        if (reqSeqRef.current !== seq || controller.signal.aborted) return;
        setState({
          loading: false,
          items: Array.isArray(res.data) ? res.data : [],
          pagination: res.pagination || null,
          error: null,
        });
      })
      .catch((err) => {
        if (reqSeqRef.current !== seq || controller.signal.aborted || err?.isAborted) return;
        setState({
          loading: false,
          items: [],
          pagination: null,
          error: getUserFriendlyErrorMessage(err, 'Unable to load products right now.'),
        });
      });

    return () => {
      controller.abort();
    };
  }, [urlQuery, category, brand, minPriceRupees, maxPriceRupees, inStock, sort, page, reloadTick]);

  const clearAll = () => {
    setSearchInput('');
    setSearchParams({});
  };

  const hasActiveFilters = Boolean(
    urlQuery || category || brand || minPriceRupees || maxPriceRupees || inStock
  );

  const activeChips = [];
  if (urlQuery) activeChips.push({ label: `Search: "${urlQuery}"`, onRemove: () => { setSearchInput(''); updateParams({ q: '' }); } });
  if (category) activeChips.push({ label: `Category: ${category}`, onRemove: () => updateParams({ category: '' }) });
  if (brand) activeChips.push({ label: `Brand: ${brand}`, onRemove: () => updateParams({ brand: '' }) });
  if (minPriceRupees) activeChips.push({ label: `Min: ₹${minPriceRupees}`, onRemove: () => updateParams({ minPrice: '' }) });
  if (maxPriceRupees) activeChips.push({ label: `Max: ₹${maxPriceRupees}`, onRemove: () => updateParams({ maxPrice: '' }) });
  if (inStock) activeChips.push({ label: 'In stock only', onRemove: () => updateParams({ inStock: '' }) });

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mb-8 border-b border-border pb-6">
        <h1 className="font-display text-4xl font-semibold text-ink sm:text-5xl">
          All Products
        </h1>
        <p className="mt-2 text-sm text-ink-muted">
          Reserve cosmetics online and collect from our physical store counter. All prices shown in
          INR.
        </p>
      </div>

      <div className="grid gap-8 lg:grid-cols-[260px_1fr]">
        <ProductFilters
          searchValue={searchInput}
          onSearchChange={setSearchInput}
          category={category}
          onCategoryChange={(val) => updateParams({ category: val })}
          brand={brand}
          onBrandChange={(val) => updateParams({ brand: val })}
          minPriceRupees={minPriceRupees}
          maxPriceRupees={maxPriceRupees}
          onPriceChange={(minVal, maxVal) =>
            updateParams({ minPrice: minVal, maxPrice: maxVal })
          }
          inStock={inStock}
          onInStockChange={(checked) => updateParams({ inStock: checked ? 'true' : '' })}
          onClearAll={clearAll}
          categories={categoriesState.data || []}
          brands={brandsState.data || []}
          hasActiveFilters={hasActiveFilters}
        />

        <div className="min-w-0">
          {/* Toolbar */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink-muted">
              {state.loading
                ? 'Loading products...'
                : state.pagination
                  ? `Showing ${state.items.length} of ${state.pagination.total} product${state.pagination.total === 1 ? '' : 's'}`
                  : ''}
            </p>
            <ProductSort
              value={sort}
              onChange={(val) => updateParams({ sort: val })}
            />
          </div>

          {/* Active filter chips */}
          {activeChips.length > 0 ? (
            <div className="mb-5 flex flex-wrap items-center gap-2" aria-label="Active filters">
              {activeChips.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={chip.onRemove}
                  className="inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent-soft px-3 py-1 text-xs font-medium text-ink transition-colors hover:border-accent"
                >
                  <span>{chip.label}</span>
                  <X className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : null}

          {state.error ? (
            <ErrorState
              title="Could not load products"
              message={state.error}
              onRetry={() => setReloadTick((n) => n + 1)}
            />
          ) : !state.loading && state.items.length === 0 ? (
            <EmptyState
              icon={SearchX}
              title="No matching products found"
              description="Try adjusting your search or clearing one or more filters."
              actionLabel={hasActiveFilters ? 'Clear all filters' : undefined}
              onAction={hasActiveFilters ? clearAll : undefined}
            />
          ) : (
            <>
              <ProductGrid
                products={state.items}
                loading={state.loading}
                skeletonCount={PAGE_LIMIT}
              />
              {!state.loading ? (
                <Pagination
                  pagination={state.pagination}
                  onPageChange={(nextPage) => updateParams({ page: nextPage }, { resetPage: false })}
                />
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
