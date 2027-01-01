import { useState } from 'react';
import { Search, Tag } from 'lucide-react';
import { useDebounce } from '../hooks/useDebounce.js';
import { useAsync } from '../hooks/useAsync.js';
import { listBrands } from '../features/brands/brandService.js';
import { BrandCard } from '../features/brands/BrandCard.jsx';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/index.js';

export function BrandsPage() {
  const [searchInput, setSearchInput] = useState('');
  const debouncedQuery = useDebounce(searchInput, 250);

  const brandsState = useAsync(
    (signal) => listBrands({ q: debouncedQuery.trim() }, signal).then((r) => r.data || []),
    [debouncedQuery]
  );

  const items = brandsState.data || [];

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <h1 className="font-display text-4xl font-semibold text-ink sm:text-5xl">Brands</h1>
          <p className="mt-2 text-sm text-ink-muted">
            Discover active cosmetics brands carried in our shop.
          </p>
        </div>

        <div className="w-full sm:w-72">
          <label htmlFor="brands-search" className="sr-only">
            Search brands
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
              aria-hidden="true"
            />
            <input
              id="brands-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search brands..."
              className="block w-full rounded-md border border-border bg-surface py-2.5 pl-9 pr-3 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
          </div>
        </div>
      </div>

      {brandsState.loading ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4" role="status" aria-label="Loading brands">
          {Array.from({ length: 8 }, (_, idx) => (
            <Skeleton key={idx} className="h-36 w-full rounded-lg" />
          ))}
        </div>
      ) : brandsState.error ? (
        <ErrorState
          title="Could not load brands"
          message={brandsState.error}
          onRetry={brandsState.reload}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Tag}
          title="No matching brands found"
          description={
            debouncedQuery.trim()
              ? 'Try clearing your search term to browse all brands.'
              : 'Active brands will appear here once added to the store catalog.'
          }
          actionLabel={debouncedQuery.trim() ? 'Clear search' : undefined}
          onAction={debouncedQuery.trim() ? () => setSearchInput('') : undefined}
        />
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
          {items.map((brand) => (
            <BrandCard key={brand.slug} brand={brand} />
          ))}
        </div>
      )}
    </div>
  );
}
