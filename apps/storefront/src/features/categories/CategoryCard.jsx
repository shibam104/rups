import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

export function CategoryCard({ category }) {
  const initial = category.name?.charAt(0)?.toUpperCase() || 'C';
  const children = Array.isArray(category.children) ? category.children : [];

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-card">
      <Link
        to={`/products?category=${encodeURIComponent(category.slug)}`}
        className="group flex flex-1 flex-col"
      >
        <div className="relative aspect-[16/10] w-full overflow-hidden bg-subtle">
          {category.image?.url ? (
            <img
              src={category.image.url}
              alt={category.name}
              loading="lazy"
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-accent-soft/60">
              <span className="font-display text-5xl font-semibold text-accent/70">
                {initial}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-1 flex-col p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-2xl font-semibold text-ink group-hover:text-accent">
              {category.name}
            </h3>
            <ArrowRight
              className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent"
              aria-hidden="true"
            />
          </div>
          {category.description ? (
            <p className="mt-1.5 line-clamp-2 text-sm text-ink-muted">{category.description}</p>
          ) : null}
        </div>
      </Link>

      {children.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 border-t border-border px-5 py-3">
          {children.map((child) => (
            <Link
              key={child.slug}
              to={`/products?category=${encodeURIComponent(child.slug)}`}
              className="rounded-full border border-border bg-subtle/60 px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
            >
              {child.name}
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}
