import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Boxes,
  ChevronDown,
  FolderTree,
  Image,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Settings,
  ShoppingBag,
  Tag,
  User,
  X,
} from 'lucide-react';
import { appConfig } from '../../lib/config.js';
import { getUserFriendlyErrorMessage } from '../../lib/errors.js';
import { useAdminAuth } from '../../context/AdminAuthContext.jsx';
import { getRoleLabel } from '../../features/auth/roles.js';
import { Badge } from '../ui/index.js';

export const ADMIN_NAV_ITEMS = Object.freeze([
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/products', label: 'Products', icon: Package },
  { to: '/categories', label: 'Categories', icon: FolderTree },
  { to: '/brands', label: 'Brands', icon: Tag },
  { to: '/inventory', label: 'Inventory', icon: Boxes },
  { to: '/orders', label: 'Orders', icon: ShoppingBag },
  { to: '/media', label: 'Media', icon: Image },
  { to: '/settings', label: 'Settings', icon: Settings },
]);

function SidebarContent({ onNavigate = undefined }) {
  return (
    <div className="flex h-full flex-col bg-sidebar text-white">
      <div className="flex h-16 items-center border-b border-sidebar-border px-5">
        <div>
          <p className="font-display text-xl font-semibold leading-none tracking-tight text-white">
            {appConfig.storeName}
          </p>
          <p className="mt-0.5 text-[11px] uppercase tracking-widest text-white/60">
            Admin Console
          </p>
        </div>
      </div>

      <nav aria-label="Admin navigation" className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        {ADMIN_NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={onNavigate}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-accent text-white'
                    : 'text-white/80 hover:bg-sidebar-hover hover:text-white'
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>

      <div className="border-t border-sidebar-border px-5 py-3 text-[11px] text-white/50">
        Single-store pickup operations
      </div>
    </div>
  );
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true'
  );
}

export function AdminLayout() {
  const { user, logout } = useAdminAuth();
  const navigate = useNavigate();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  const menuRef = useRef(null);
  const menuButtonRef = useRef(null);
  const drawerRef = useRef(null);
  const closeButtonRef = useRef(null);
  const previousFocusRef = useRef(null);
  const loggingOutRef = useRef(false);

  // Close profile menu on Escape
  useEffect(() => {
    if (!menuOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [menuOpen]);

  // Manage mobile drawer focus, keyboard trap, Escape close, and focus restoration
  useEffect(() => {
    if (!mobileOpen) return undefined;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : menuButtonRef.current;

    const focusDrawerFallback = () => {
      const currentDrawer = drawerRef.current;
      if (
        closeButtonRef.current &&
        closeButtonRef.current.isConnected &&
        !closeButtonRef.current.disabled
      ) {
        closeButtonRef.current.focus();
        return;
      }
      const focusables = getFocusableElements(currentDrawer);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        currentDrawer?.focus();
      }
    };

    focusDrawerFallback();

    let redirectingFocus = false;

    const handleFocusIn = (e) => {
      if (redirectingFocus) return;
      const currentDrawer = drawerRef.current;
      if (!currentDrawer || !currentDrawer.isConnected) return;
      if (e.target instanceof Node && currentDrawer.contains(e.target)) return;

      redirectingFocus = true;
      try {
        focusDrawerFallback();
      } finally {
        redirectingFocus = false;
      }
    };

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMobileOpen(false);
        return;
      }

      if (e.key !== 'Tab') return;

      const currentDrawer = drawerRef.current;
      const focusables = getFocusableElements(currentDrawer);
      if (focusables.length === 0) {
        e.preventDefault();
        currentDrawer?.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (!currentDrawer?.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (e.shiftKey && (active === first || active === currentDrawer)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('focusin', handleFocusIn);
      const target =
        previousFocusRef.current && previousFocusRef.current.isConnected
          ? previousFocusRef.current
          : menuButtonRef.current;
      previousFocusRef.current = null;
      if (target && target.isConnected && typeof target.focus === 'function') {
        target.focus();
      }
    };
  }, [mobileOpen]);

  // Close profile menu when clicking outside
  useEffect(() => {
    if (!menuOpen) return undefined;
    const handleClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [menuOpen]);

  const handleLogout = async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    setLoggingOut(true);
    setLogoutError('');

    try {
      await logout();
      setMenuOpen(false);
      setMobileOpen(false);
      navigate('/login', { replace: true });
    } catch (err) {
      setLogoutError(
        getUserFriendlyErrorMessage(
          err,
          'Could not complete sign-out right now. Please try again.'
        )
      );
    } finally {
      loggingOutRef.current = false;
      setLoggingOut(false);
    }
  };

  const displayName = user?.name || 'Staff Member';
  const roleLabel = getRoleLabel(user?.role);

  return (
    <div className="flex min-h-screen bg-canvas">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 lg:block">
        <div className="sticky top-0 h-screen">
          <SidebarContent />
        </div>
      </aside>

      {/* Mobile navigation drawer */}
      {mobileOpen ? (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation menu"
        >
          <div
            data-testid="mobile-drawer-backdrop"
            className="fixed inset-0 bg-ink/50"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <div
            ref={drawerRef}
            tabIndex={-1}
            className="relative z-10 flex w-64 max-w-[80vw] flex-col focus:outline-none"
          >
            <button
              ref={closeButtonRef}
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation menu"
              className="absolute right-3 top-4 z-20 rounded-md p-1.5 text-white/80 hover:bg-sidebar-hover hover:text-white"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
            <SidebarContent onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>
      ) : null}

      {/* Main content area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-border bg-surface px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={mobileOpen}
              className="inline-flex items-center justify-center rounded-md p-2 text-ink hover:bg-subtle lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <span className="text-sm font-medium text-ink-muted">
              {appConfig.storeName} &middot; Operations
            </span>
          </div>

          <div className="flex items-center gap-3">
            <Badge tone={user?.role === 'admin' ? 'accent' : 'neutral'}>{roleLabel}</Badge>

            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-sm font-medium text-ink transition-colors hover:bg-subtle"
              >
                <User className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                <span className="hidden max-w-[140px] truncate sm:inline">{displayName}</span>
                <ChevronDown className="h-4 w-4 text-ink-muted" aria-hidden="true" />
              </button>

              {menuOpen ? (
                <div
                  role="menu"
                  aria-label="Account menu"
                  className="absolute right-0 mt-2 w-60 rounded-lg border border-border bg-surface p-2 shadow-lg"
                >
                  <div className="border-b border-border px-3 py-2">
                    <p className="truncate text-sm font-medium text-ink">{displayName}</p>
                    <p className="truncate text-xs text-ink-muted">{user?.email}</p>
                    <p className="mt-1 text-[11px] font-medium uppercase tracking-wider text-accent">
                      {roleLabel}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleLogout}
                    disabled={loggingOut}
                    className="mt-1 flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium text-danger transition-colors hover:bg-danger-soft disabled:opacity-55"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    <span>{loggingOut ? 'Signing out...' : 'Sign Out'}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>

        {logoutError ? (
          <div
            role="alert"
            className="mx-4 mt-4 rounded-md border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger sm:mx-6"
          >
            {logoutError}
          </div>
        ) : null}

        <main className="flex-1 p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
