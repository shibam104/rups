import { Link } from 'react-router-dom';

export function BrandCard({ brand }) {
  return (
    <Link
      to={`/products?brand=${encodeURIComponent(brand.slug)}`}
      className="group flex h-full flex-col items-center justify-center rounded-lg border border-border bg-surface p-6 text-center shadow-card transition-shadow hover:shadow-dialog focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <div className="flex h-16 w-full items-center justify-center">
        {brand.logo?.url ? (
          <img
            src={brand.logo.url}
            alt={`${brand.name} logo`}
            loading="lazy"
            className="max-h-14 max-w-[140px] object-contain"
          />
        ) : (
          <span className="font-display text-2xl font-semibold tracking-wide text-ink group-hover:text-accent">
            {brand.name}
          </span>
        )}
      </div>
      <h3 className="mt-3 text-sm font-semibold text-ink group-hover:text-accent">{brand.name}</h3>
      {brand.description ? (
        <p className="mt-1 line-clamp-2 text-xs text-ink-muted">{brand.description}</p>
      ) : null}
    </Link>
  );
}
