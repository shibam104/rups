import { Layers } from 'lucide-react';
import { useAsync } from '../hooks/useAsync.js';
import { listCategories } from '../features/categories/categoryService.js';
import { CategoryCard } from '../features/categories/CategoryCard.jsx';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/index.js';

export function CategoriesPage() {
  const categoriesState = useAsync(
    (signal) => listCategories({ format: 'tree' }, signal).then((r) => r.data || []),
    []
  );

  const items = categoriesState.data || [];

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mb-8 border-b border-border pb-6">
        <h1 className="font-display text-4xl font-semibold text-ink sm:text-5xl">Categories</h1>
        <p className="mt-2 text-sm text-ink-muted">
          Browse active cosmetics and skincare departments available for in-store pickup.
        </p>
      </div>

      {categoriesState.loading ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-label="Loading categories">
          {Array.from({ length: 6 }, (_, idx) => (
            <Skeleton key={idx} className="h-60 w-full rounded-lg" />
          ))}
        </div>
      ) : categoriesState.error ? (
        <ErrorState
          title="Could not load categories"
          message={categoriesState.error}
          onRetry={categoriesState.reload}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Layers}
          title="No categories available"
          description="Active categories will appear here once configured in the store catalog."
        />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((cat) => (
            <CategoryCard key={cat.slug} category={cat} />
          ))}
        </div>
      )}
    </div>
  );
}
