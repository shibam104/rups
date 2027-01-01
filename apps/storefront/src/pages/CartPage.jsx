import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, MapPin, ShoppingBag, Sparkles, Trash2 } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import { formatInr } from '../lib/format.js';
import { useCart } from '../context/CartContext.jsx';
import { useFeedback } from '../context/FeedbackContext.jsx';
import { MAX_CART_QTY } from '../features/cart/guestCartStorage.js';
import { QuantityControl } from '../features/cart/QuantityControl.jsx';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorState,
  LoadingState,
} from '../components/ui/index.js';

function getItemStatus(item) {
  if (!item.isAvailable) {
    return { tone: 'danger', label: 'Unavailable' };
  }
  if (item.availableQuantity <= 0) {
    return { tone: 'danger', label: 'Out of stock' };
  }
  if (item.quantity > item.availableQuantity) {
    return { tone: 'warning', label: `Only ${item.availableQuantity} left` };
  }
  return { tone: 'success', label: 'In stock' };
}

export function CartPage() {
  const {
    items,
    subtotalPaise,
    itemCount,
    hasIssues,
    loading,
    error,
    mergeError,
    clearing,
    isVariantMutating,
    updateQuantity,
    removeItem,
    clearCart,
    refreshCart,
  } = useCart();
  const { notify } = useFeedback();
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const handleQuantityChange = async (item, nextQty) => {
    try {
      await updateQuantity(item.variantId, nextQty);
    } catch (err) {
      notify(getUserFriendlyErrorMessage(err, 'Could not update item quantity.'), {
        tone: 'error',
      });
    }
  };

  const handleRemove = async (item) => {
    try {
      await removeItem(item.variantId);
      notify(`Removed ${item.name} from your bag.`, { tone: 'info' });
    } catch (err) {
      notify(getUserFriendlyErrorMessage(err, 'Could not remove item.'), { tone: 'error' });
    }
  };

  const handleConfirmClear = async () => {
    try {
      await clearCart();
      setConfirmClearOpen(false);
      notify('Shopping bag cleared.', { tone: 'info' });
    } catch (err) {
      notify(getUserFriendlyErrorMessage(err, 'Could not clear bag.'), { tone: 'error' });
    }
  };

  if (loading && items.length === 0) {
    return (
      <div className="store-container py-16">
        <LoadingState message="Loading your shopping bag..." />
      </div>
    );
  }

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <h1 className="font-display text-4xl font-semibold text-ink sm:text-5xl">
            Shopping Bag
          </h1>
          <p className="mt-2 text-sm text-ink-muted">
            {itemCount === 0
              ? 'Your bag is currently empty.'
              : `${itemCount} item${itemCount === 1 ? '' : 's'} reserved for in-store pickup once you complete checkout.`}
          </p>
        </div>

        {items.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-danger hover:bg-danger-soft"
            onClick={() => setConfirmClearOpen(true)}
            disabled={clearing}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Clear Bag
          </Button>
        ) : null}
      </div>

      {mergeError ? (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-lg border border-warning/30 bg-warning-soft p-4 text-sm text-warning"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{mergeError}</span>
        </div>
      ) : null}

      {error ? (
        <div className="mb-6">
          <ErrorState
            title="Could not refresh bag pricing"
            message={error}
            onRetry={() => refreshCart()}
          />
        </div>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          icon={ShoppingBag}
          title="Your shopping bag is empty"
          description="Browse our cosmetics catalog to select your shades and sizes for in-store pickup."
        />
      ) : (
        <div className="grid gap-8 lg:grid-cols-[1fr_340px]">
          <div className="space-y-4">
            {hasIssues ? (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-lg border border-danger/25 bg-danger-soft/70 p-4 text-sm text-danger"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  One or more items in your bag are unavailable or exceed current store stock.
                  Please adjust quantities or remove unavailable items.
                </span>
              </div>
            ) : null}

            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface shadow-card">
              {items.map((item) => {
                const status = getItemStatus(item);
                const busy = isVariantMutating(item.variantId);
                const maxQty = item.isAvailable
                  ? Math.min(Math.max(item.availableQuantity, 0), MAX_CART_QTY)
                  : 0;
                const optionText = Object.entries(item.optionValues || {})
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(' · ');

                return (
                  <li key={item.variantId} className="flex flex-col gap-4 p-4 sm:flex-row sm:p-5">
                    <div className="h-24 w-20 shrink-0 overflow-hidden rounded-md border border-border bg-subtle sm:h-28 sm:w-24">
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt={item.name}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-ink-muted/60">
                          <Sparkles className="h-5 w-5" aria-hidden="true" />
                        </div>
                      )}
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          {item.slug ? (
                            <Link
                              to={`/products/${encodeURIComponent(item.slug)}`}
                              className="font-display text-xl font-semibold text-ink hover:text-accent"
                            >
                              {item.name}
                            </Link>
                          ) : (
                            <p className="font-display text-xl font-semibold text-ink">
                              {item.name}
                            </p>
                          )}
                          {item.variantLabel || optionText ? (
                            <p className="text-xs text-ink-muted">
                              {optionText || item.variantLabel}
                            </p>
                          ) : null}
                        </div>

                        <div className="text-right">
                          <p className="text-sm font-semibold text-ink">
                            {Number.isInteger(item.lineTotalPaise)
                              ? formatInr(item.lineTotalPaise)
                              : '—'}
                          </p>
                          {Number.isInteger(item.unitPricePaise) ? (
                            <p className="text-xs text-ink-muted">
                              {formatInr(item.unitPricePaise)} each
                            </p>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={status.tone}>{status.label}</Badge>
                        {item.isAvailable && item.quantity > item.availableQuantity && item.availableQuantity > 0 ? (
                          <span className="text-xs text-danger">
                            Reduce quantity to {item.availableQuantity} or fewer.
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-2">
                        <QuantityControl
                          value={item.quantity}
                          onChange={(nextQty) => handleQuantityChange(item, nextQty)}
                          min={1}
                          max={maxQty}
                          disabled={!item.isAvailable || item.availableQuantity <= 0 || busy}
                          label={`Quantity for ${item.name}`}
                        />

                        <button
                          type="button"
                          onClick={() => handleRemove(item)}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Remove
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          <Card className="h-fit">
            <h2 className="font-display text-2xl font-semibold text-ink">Bag Summary</h2>
            <dl className="mt-4 space-y-2.5 text-sm">
              <div className="flex items-center justify-between text-ink-muted">
                <dt>Total items</dt>
                <dd className="font-medium text-ink">{itemCount}</dd>
              </div>
              <div className="flex items-center justify-between border-t border-border pt-3 text-base font-semibold text-ink">
                <dt>Subtotal</dt>
                <dd>{formatInr(subtotalPaise)}</dd>
              </div>
            </dl>

            <p className="mt-3 text-xs leading-relaxed text-ink-muted">
              Final taxes and payable total are calculated by the server during checkout. Prices
              shown in INR.
            </p>

            <div className="mt-4 flex items-start gap-2 rounded-md border border-border bg-subtle/60 p-3 text-xs text-ink-muted">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{appConfig.pickupLabel}</span>
            </div>

            <div className="mt-4">
              {hasIssues ? (
                <div className="rounded-md border border-danger/25 bg-danger-soft/60 p-3 text-xs leading-relaxed text-danger">
                  Resolve unavailable or low-stock items above before proceeding to checkout.
                </div>
              ) : (
                <Link
                  to="/checkout"
                  className="inline-flex w-full items-center justify-center rounded-md bg-accent px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
                >
                  Proceed to Checkout
                </Link>
              )}
            </div>
          </Card>
        </div>
      )}

      <div className="mt-8 flex justify-center sm:justify-start">
        <Link to="/products" className="text-sm font-medium text-accent hover:underline">
          &larr; Continue shopping
        </Link>
      </div>

      <Dialog
        open={confirmClearOpen}
        onClose={() => setConfirmClearOpen(false)}
        title="Clear shopping bag?"
        description="This will remove all items from your shopping bag."
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmClearOpen(false)}>
            Cancel
          </Button>
          <Button variant="danger" loading={clearing} onClick={handleConfirmClear}>
            Clear Bag
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
