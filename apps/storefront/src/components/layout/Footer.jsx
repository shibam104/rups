import { Link } from 'react-router-dom';
import { MapPin, ShoppingBag } from 'lucide-react';
import { appConfig } from '../../lib/config.js';

export function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-border bg-subtle/60">
      <div className="store-container grid gap-10 py-12 md:grid-cols-3">
        <div>
          <p className="font-display text-2xl font-semibold text-ink">{appConfig.storeName}</p>
          <p className="mt-3 max-w-xs text-sm leading-relaxed text-ink-muted">
            Curated beauty and skincare available to reserve online and collect directly from our
            physical store counter.
          </p>
        </div>

        <div>
          <h2 className="font-sans text-xs font-semibold uppercase tracking-wider text-ink">
            Browse
          </h2>
          <ul className="mt-3 space-y-2 text-sm text-ink-muted">
            <li>
              <Link to="/products" className="hover:text-accent">
                All Products
              </Link>
            </li>
            <li>
              <Link to="/categories" className="hover:text-accent">
                Categories
              </Link>
            </li>
            <li>
              <Link to="/brands" className="hover:text-accent">
                Brands
              </Link>
            </li>
            <li>
              <Link to="/cart" className="hover:text-accent">
                Shopping Bag
              </Link>
            </li>
            <li>
              <Link to="/orders/lookup" className="hover:text-accent">
                Find Guest Order
              </Link>
            </li>
          </ul>
        </div>

        <div>
          <h2 className="font-sans text-xs font-semibold uppercase tracking-wider text-ink">
            Collection Policy
          </h2>
          <div className="mt-3 space-y-2.5 text-sm text-ink-muted">
            <p className="flex items-start gap-2">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{appConfig.pickupLabel}</span>
            </p>
            <p className="flex items-start gap-2">
              <ShoppingBag className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>Pay online via Razorpay or pay in person at the store counter.</span>
            </p>
          </div>
        </div>
      </div>

      <div className="border-t border-border">
        <div className="store-container flex flex-col items-center justify-between gap-2 py-5 text-xs text-ink-muted sm:flex-row">
          <p>
            &copy; {year} {appConfig.storeName}. All rights reserved.
          </p>
          <p>Prices shown in INR &middot; In-store pickup only</p>
        </div>
      </div>
    </footer>
  );
}
