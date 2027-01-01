import { Link } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { formatPriceRange } from '../../lib/format.js';
import { Badge } from '../../components/ui/index.js';

function getPrimaryImage(product) {
  const images = Array.isArray(product?.images) ? product.images : [];
  const primary = images.find((img) => img.isPrimary) || images[0];
  if (primary?.url) {
    return { url: primary.url, alt: primary.alt || product.name };
  }
  const variantImg = (product?.variants || []).flatMap((v) => v.images || [])[0];
  if (variantImg?.url) {
    return { url: variantImg.url, alt: variantImg.alt || product.name };
  }
  return null;
}

export function ProductCard({ product }) {
  const image = getPrimaryImage(product);
  const priceText = formatPriceRange(product.minPricePaise, product.maxPricePaise);
  const variantCount = Array.isArray(product.variants) ? product.variants.length : 0;

  return (
    <Link
      to={`/products/${encodeURIComponent(product.slug)}`}
      className="group flex h-full flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-card transition-shadow hover:shadow-dialog focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <div className="relative aspect-[4/5] w-full overflow-hidden bg-subtle">
        {image ? (
          <img
            src={image.url}
            alt={image.alt}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-ink-muted/60">
            <Sparkles className="h-8 w-8" aria-hidden="true" />
            <span className="text-xs uppercase tracking-wider">No image</span>
          </div>
        )}
        <div className="absolute left-3 top-3">
          <Badge tone={product.inStock ? 'success' : 'danger'}>
            {product.inStock ? 'In Stock' : 'Out of Stock'}
          </Badge>
        </div>
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted">
          {product.brand?.name ? (
            <span className="font-medium uppercase tracking-wider text-accent">
              {product.brand.name}
            </span>
          ) : null}
          {product.category?.name ? <span>&middot; {product.category.name}</span> : null}
        </div>

        <h3 className="mt-1.5 font-display text-xl font-semibold leading-snug text-ink group-hover:text-accent">
          {product.name}
        </h3>

        <div className="mt-auto flex items-baseline justify-between gap-2 pt-3">
          <span className="text-sm font-semibold text-ink">{priceText}</span>
          {product.hasVariants && variantCount > 1 ? (
            <span className="text-xs text-ink-muted">{variantCount} options</span>
          ) : null}
        </div>
      </div>
    </Link>
  );
}
