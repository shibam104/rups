import { Link } from 'react-router-dom';
import { ArrowRight, CreditCard, MapPin, ShieldCheck } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { useAsync } from '../hooks/useAsync.js';
import { listProducts } from '../features/products/productService.js';
import { ProductGrid } from '../features/products/ProductGrid.jsx';
import { listCategories } from '../features/categories/categoryService.js';
import { CategoryCard } from '../features/categories/CategoryCard.jsx';
import { listBrands } from '../features/brands/brandService.js';
import { BrandCard } from '../features/brands/BrandCard.jsx';
import { Badge, Card, EmptyState, ErrorState, Skeleton } from '../components/ui/index.js';

export function HomePage() {
  // No dedicated featured-products endpoint exists; display the 8 newest active products.
  const latestProducts = useAsync(
    (signal) => listProducts({ sort: 'newest', page: 1, limit: 8 }, signal).then((r) => r.data || []),
    []
  );
  const categories = useAsync(
    (signal) => listCategories({ format: 'tree' }, signal).then((r) => r.data || []),
    []
  );
  const brands = useAsync(
    (signal) => listBrands({}, signal).then((r) => r.data || []),
    []
  );

  const visibleCategories = (categories.data || []).slice(0, 6);
  const visibleBrands = (brands.data || []).slice(0, 8);

  return (
    <div>
      {/* Editorial Hero */}
      <section className="border-b border-border bg-subtle/50">
        <div className="store-container py-16 sm:py-24">
          <Badge tone="accent">In-Store Pickup Only</Badge>
          <h1 className="mt-5 max-w-2xl font-display text-4xl font-semibold leading-[1.08] text-ink sm:text-5xl lg:text-6xl">
            Everyday beauty essentials, reserved online for counter pickup.
          </h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-ink-muted">
            {appConfig.storeName} brings our physical shop online. Browse authentic shades and
            sizes with live store availability, then collect your order directly from our counter —
            no shipping or delivery fees.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link
              to="/products"
              className="inline-flex items-center justify-center gap-2 rounded-md bg-accent px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
            >
              Shop All Products
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link
              to="/categories"
              className="inline-flex items-center justify-center rounded-md border border-border bg-surface px-6 py-3 text-sm font-medium text-ink transition-colors hover:bg-subtle"
            >
              Browse Categories
            </Link>
          </div>
        </div>
      </section>

      {/* Categories */}
      <section className="store-container py-14 sm:py-16" aria-labelledby="home-categories-heading">
        <div className="mb-7 flex items-end justify-between gap-4">
          <div>
            <h2
              id="home-categories-heading"
              className="font-display text-3xl font-semibold text-ink sm:text-4xl"
            >
              Shop by Category
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Explore active departments available in our store.
            </p>
          </div>
          <Link
            to="/categories"
            className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-accent hover:underline"
          >
            View all
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>

        {categories.loading ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-label="Loading categories">
            {Array.from({ length: 3 }, (_, idx) => (
              <Skeleton key={idx} className="h-56 w-full rounded-lg" />
            ))}
          </div>
        ) : categories.error ? (
          <ErrorState
            title="Could not load categories"
            message={categories.error}
            onRetry={categories.reload}
          />
        ) : visibleCategories.length === 0 ? (
          <EmptyState
            title="No categories available yet"
            description="Check back soon as we update our in-store departments."
          />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {visibleCategories.map((cat) => (
              <CategoryCard key={cat.slug} category={cat} />
            ))}
          </div>
        )}
      </section>

      {/* New Arrivals (via GET /api/v1/products?sort=newest&limit=8) */}
      <section
        className="border-y border-border bg-subtle/35 py-14 sm:py-16"
        aria-labelledby="home-arrivals-heading"
      >
        <div className="store-container">
          <div className="mb-7 flex items-end justify-between gap-4">
            <div>
              <h2
                id="home-arrivals-heading"
                className="font-display text-3xl font-semibold text-ink sm:text-4xl"
              >
                New Arrivals
              </h2>
              <p className="mt-1 text-sm text-ink-muted">
                Latest additions from our store catalog, priced in INR.
              </p>
            </div>
            <Link
              to="/products?sort=newest"
              className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-accent hover:underline"
            >
              Browse catalog
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>

          {latestProducts.loading ? (
            <ProductGrid loading skeletonCount={4} />
          ) : latestProducts.error ? (
            <ErrorState
              title="Could not load new arrivals"
              message={latestProducts.error}
              onRetry={latestProducts.reload}
            />
          ) : (latestProducts.data || []).length === 0 ? (
            <EmptyState
              title="No products listed right now"
              description="Our online catalog is currently being stocked. Please check back shortly."
            />
          ) : (
            <ProductGrid products={latestProducts.data} />
          )}
        </div>
      </section>

      {/* Brands */}
      <section className="store-container py-14 sm:py-16" aria-labelledby="home-brands-heading">
        <div className="mb-7 flex items-end justify-between gap-4">
          <div>
            <h2
              id="home-brands-heading"
              className="font-display text-3xl font-semibold text-ink sm:text-4xl"
            >
              Brands We Carry
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Browse products by your preferred cosmetics brands.
            </p>
          </div>
          <Link
            to="/brands"
            className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-accent hover:underline"
          >
            All brands
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>

        {brands.loading ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4" role="status" aria-label="Loading brands">
            {Array.from({ length: 4 }, (_, idx) => (
              <Skeleton key={idx} className="h-32 w-full rounded-lg" />
            ))}
          </div>
        ) : brands.error ? (
          <ErrorState
            title="Could not load brands"
            message={brands.error}
            onRetry={brands.reload}
          />
        ) : visibleBrands.length === 0 ? (
          <EmptyState
            title="No brands available yet"
            description="Brands will appear here once added to the store catalog."
          />
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {visibleBrands.map((brand) => (
              <BrandCard key={brand.slug} brand={brand} />
            ))}
          </div>
        )}
      </section>

      {/* Pickup Policy Pillars */}
      <section className="border-t border-border bg-surface py-12">
        <div className="store-container grid gap-5 md:grid-cols-3">
          <Card padding="p-5">
            <MapPin className="h-5 w-5 text-accent" aria-hidden="true" />
            <h3 className="mt-3 font-display text-2xl font-semibold text-ink">
              In-Store Pickup Only
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
              Collect every order directly at our shop counter. No courier shipping or delivery.
            </p>
          </Card>
          <Card padding="p-5">
            <CreditCard className="h-5 w-5 text-accent" aria-hidden="true" />
            <h3 className="mt-3 font-display text-2xl font-semibold text-ink">
              Razorpay or Pay at Store
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
              Choose online checkout via Razorpay or pay with cash, UPI, or card during pickup.
            </p>
          </Card>
          <Card padding="p-5">
            <ShieldCheck className="h-5 w-5 text-accent" aria-hidden="true" />
            <h3 className="mt-3 font-display text-2xl font-semibold text-ink">
              Live Store Availability
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
              Prices and stock quantities are verified directly from our store backend.
            </p>
          </Card>
        </div>
      </section>
    </div>
  );
}
