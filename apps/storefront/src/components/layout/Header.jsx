import { useRef, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { MapPin, Menu, ShoppingBag, User, X } from 'lucide-react';
import { appConfig } from '../../lib/config.js';
import { getUserFriendlyErrorMessage } from '../../lib/errors.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useCart } from '../../context/CartContext.jsx';
import { useFeedback } from '../../context/FeedbackContext.jsx';

const NAV_ITEMS = [
  { to: '/products', label: 'Shop' },
  { to: '/categories', label: 'Categories' },
  { to: '/brands', label: 'Brands' },
];

export function Header() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileLoggingOutRef = useRef(false);
  const { itemCount } = useCart();
  const { user, isAuthenticated, isInitializing, logout } = useAuth();
  const { notify } = useFeedback();
  const navigate = useNavigate();

  const firstName = user?.name?.trim()?.split(/\s+/)?.[0] || 'Account';
  const accountTo = isAuthenticated ? '/account' : isInitializing ? '/account' : '/login';
  const accountLabel = isAuthenticated ? firstName : isInitializing ? 'Account' : 'Sign in';

  const handleMobileLogout = async () => {
    if (mobileLoggingOutRef.current) return;
    mobileLoggingOutRef.current = true;
    try {
      await logout();
      setMobileOpen(false);
      notify('You have been signed out.', { tone: 'info' });
      navigate('/', { replace: true });
    } catch (err) {
      notify(
        getUserFriendlyErrorMessage(
          err,
          'Could not complete sign-out right now. Please try again.'
        ),
        { tone: 'error' }
      );
    } finally {
      mobileLoggingOutRef.current = false;
    }
  };

  const bagLabel =
    itemCount === 0
      ? 'Shopping bag'
      : `Shopping bag, ${itemCount} item${itemCount === 1 ? '' : 's'}`;

  const linkClass = ({ isActive }) =>
    `text-sm font-medium transition-colors hover:text-accent ${
      isActive ? 'text-accent' : 'text-ink'
    }`;

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-surface/95 backdrop-blur">
      {/* Pickup-only announcement bar */}
      <div className="bg-ink text-white">
        <div className="store-container flex items-center justify-center gap-2 py-2 text-center text-xs tracking-wide">
          <MapPin className="h-3.5 w-3.5 shrink-0 text-[#E6C9CC]" aria-hidden="true" />
          <span>{appConfig.pickupLabel}</span>
        </div>
      </div>

      {/* Main navigation bar */}
      <div className="store-container flex h-16 items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex items-center justify-center rounded-md p-2 text-ink hover:bg-subtle md:hidden"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav-drawer"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>

          <Link
            to="/"
            className="font-display text-2xl font-semibold tracking-tight text-ink sm:text-[1.7rem]"
          >
            {appConfig.storeName}
          </Link>
        </div>

        <nav aria-label="Primary navigation" className="hidden items-center gap-8 md:flex">
          {NAV_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} className={linkClass}>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="flex items-center gap-2 sm:gap-3">
          {isAuthenticated ? (
            <Link
              to="/account/orders"
              className="hidden rounded-md px-2.5 py-2 text-sm font-medium text-ink transition-colors hover:bg-subtle hover:text-accent sm:inline-flex"
            >
              My Orders
            </Link>
          ) : !isInitializing ? (
            <Link
              to="/orders/lookup"
              className="hidden rounded-md px-2.5 py-2 text-sm font-medium text-ink transition-colors hover:bg-subtle hover:text-accent sm:inline-flex"
            >
              Find Order
            </Link>
          ) : null}
          <Link
            to={accountTo}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-2 text-sm font-medium text-ink transition-colors hover:bg-subtle hover:text-accent"
            aria-label={isAuthenticated ? 'My account' : accountLabel}
          >
            <User className="h-5 w-5" aria-hidden="true" />
            <span className="hidden sm:inline">{accountLabel}</span>
          </Link>
          <Link
            to="/cart"
            className="relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-2 text-sm font-medium text-ink transition-colors hover:bg-subtle hover:text-accent"
            aria-label={bagLabel}
          >
            <ShoppingBag className="h-5 w-5" aria-hidden="true" />
            <span className="hidden sm:inline">Bag</span>
            {itemCount > 0 ? (
              <span
                data-testid="header-cart-count"
                className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-[11px] font-semibold leading-none text-white"
              >
                {itemCount}
              </span>
            ) : null}
          </Link>
        </div>
      </div>

      {/* Mobile navigation drawer */}
      {mobileOpen ? (
        <nav
          id="mobile-nav-drawer"
          aria-label="Mobile navigation"
          className="border-t border-border bg-surface md:hidden"
        >
          <div className="store-container flex flex-col py-3">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `rounded-md px-3 py-2.5 text-sm font-medium transition-colors hover:bg-subtle ${
                    isActive ? 'bg-accent-soft text-accent' : 'text-ink'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
            <div className="my-2 border-t border-border" />
            {isAuthenticated ? (
              <>
                <Link
                  to="/account"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-md px-3 py-2.5 text-sm font-medium text-ink hover:bg-subtle"
                >
                  My Account ({firstName})
                </Link>
                <Link
                  to="/account/orders"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-md px-3 py-2.5 text-sm font-medium text-ink hover:bg-subtle"
                >
                  My Orders
                </Link>
                <button
                  type="button"
                  onClick={handleMobileLogout}
                  className="rounded-md px-3 py-2.5 text-left text-sm font-medium text-ink hover:bg-subtle"
                >
                  Sign Out
                </button>
              </>
            ) : (
              <>
                <Link
                  to="/login"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-md px-3 py-2.5 text-sm font-medium text-ink hover:bg-subtle"
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-md px-3 py-2.5 text-sm font-medium text-ink hover:bg-subtle"
                >
                  Create Account
                </Link>
                <Link
                  to="/orders/lookup"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-md px-3 py-2.5 text-sm font-medium text-ink hover:bg-subtle"
                >
                  Find Guest Order
                </Link>
              </>
            )}
            <Link
              to="/cart"
              onClick={() => setMobileOpen(false)}
              className="flex items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium text-ink hover:bg-subtle"
            >
              <span>Shopping Bag</span>
              {itemCount > 0 ? (
                <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-white">
                  {itemCount}
                </span>
              ) : null}
            </Link>
          </div>
        </nav>
      ) : null}
    </header>
  );
}
