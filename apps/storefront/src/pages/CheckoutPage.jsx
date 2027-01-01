import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, CreditCard, MapPin, ShoppingBag, Store } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { formatInr } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useCart } from '../context/CartContext.jsx';
import { useFeedback } from '../context/FeedbackContext.jsx';
import {
  buildCheckoutFingerprint,
  createOrder,
  createRazorpayPaymentOrder,
  verifyRazorpayPayment,
} from '../features/checkout/checkoutService.js';
import {
  clearCheckoutIdempotencyKey,
  getOrPersistCheckoutIdempotencyKey,
} from '../features/checkout/checkoutIdempotencyStorage.js';
import {
  MAX_PICKUP_NOTES_LENGTH,
  getCheckoutErrorMessage,
  validateCheckoutForm,
} from '../features/checkout/checkoutValidation.js';
import { saveGuestOrderToken } from '../features/checkout/guestOrderStorage.js';
import { openRazorpayCheckout } from '../features/checkout/razorpaySdk.js';
import { Button, Card, EmptyState, Input, LoadingState } from '../components/ui/index.js';

export function CheckoutPage() {
  const { user, isAuthenticated, isInitializing } = useAuth();
  const { items, subtotalPaise, itemCount, hasIssues, loading: cartLoading, clearCart, refreshCart } =
    useCart();
  const { notify } = useFeedback();
  const navigate = useNavigate();

  const [paymentMethod, setPaymentMethod] = useState('PAY_AT_STORE');
  const [pickupNotes, setPickupNotes] = useState('');
  const [guestName, setGuestName] = useState('');
  const [guestEmail, setGuestEmail] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const navigatingRef = useRef(false);
  const pendingOrderRef = useRef({ fingerprint: null, order: null, guestToken: null });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const guestContact = useMemo(
    () => ({ name: guestName, email: guestEmail, phone: guestPhone }),
    [guestName, guestEmail, guestPhone]
  );

  const fingerprint = useMemo(
    () =>
      buildCheckoutFingerprint({
        isAuthenticated,
        paymentMethod,
        pickupNotes,
        guest: guestContact,
        items,
      }),
    [isAuthenticated, paymentMethod, pickupNotes, guestContact, items]
  );

  const navigateToOrder = (order, extraState = {}) => {
    navigatingRef.current = true;
    const orderRef = isAuthenticated ? order.id : order.orderNumber;
    navigate(`/orders/${encodeURIComponent(orderRef)}`, {
      replace: true,
      state: { order, ...extraState },
    });
  };

  const startRazorpayFlow = async (order, guestToken, tokenWarning = null) => {
    if (mountedRef.current) {
      setStatusMessage('Initializing online payment...');
    }

    let rzpConfig;
    try {
      const rzpRes = await createRazorpayPaymentOrder({
        isAuthenticated,
        orderId: order.id,
        orderNumber: order.orderNumber,
        token: guestToken,
      });
      rzpConfig = rzpRes.data;
    } catch (err) {
      navigateToOrder(order, {
        paymentError: getCheckoutErrorMessage(err),
        paymentErrorCode: err?.code || null,
        guestTokenWarning: tokenWarning,
        guestTokenInMemory: tokenWarning ? guestToken : null,
      });
      return;
    }

    if (mountedRef.current) {
      setStatusMessage('Opening Razorpay Checkout...');
    }

    try {
      await openRazorpayCheckout({
        keyId: rzpConfig.keyId,
        razorpayOrderId: rzpConfig.razorpayOrderId,
        amountPaise: rzpConfig.amountPaise,
        currency: rzpConfig.currency,
        storeName: appConfig.storeName,
        orderNumber: rzpConfig.orderNumber,
        customer: order.customerSnapshot,
        onDismiss: () => {
          navigateToOrder(order, {
            modalDismissed: true,
            guestTokenWarning: tokenWarning,
            guestTokenInMemory: tokenWarning ? guestToken : null,
          });
        },
        onFailure: () => {
          navigateToOrder(order, {
            paymentError:
              'Payment was not completed. Check your order status below or retry before your reservation expires.',
            guestTokenWarning: tokenWarning,
            guestTokenInMemory: tokenWarning ? guestToken : null,
          });
        },
        onSuccess: async (rzpResponse) => {
          try {
            const verifyRes = await verifyRazorpayPayment({
              isAuthenticated,
              orderId: order.id,
              orderNumber: order.orderNumber,
              token: guestToken,
              razorpayOrderId: rzpResponse.razorpay_order_id,
              razorpayPaymentId: rzpResponse.razorpay_payment_id,
              razorpaySignature: rzpResponse.razorpay_signature,
            });
            const verification = verifyRes.data || {};
            const awaitingWebhook = Boolean(verification.awaitingWebhook);
            navigateToOrder(
              {
                ...order,
                orderStatus: verification.orderStatus || order.orderStatus,
                paymentStatus: verification.paymentStatus || order.paymentStatus,
                reservationStatus: verification.reservationStatus || order.reservationStatus,
                needsManualReview:
                  typeof verification.needsManualReview === 'boolean'
                    ? verification.needsManualReview
                    : order.needsManualReview,
              },
              {
                verificationReceived: true,
                awaitingWebhook,
                guestTokenWarning: tokenWarning,
                guestTokenInMemory: tokenWarning ? guestToken : null,
              }
            );
          } catch (verifyErr) {
            navigateToOrder(order, {
              paymentError: getCheckoutErrorMessage(verifyErr),
              paymentErrorCode: verifyErr?.code || null,
              guestTokenWarning: tokenWarning,
              guestTokenInMemory: tokenWarning ? guestToken : null,
            });
          }
        },
      });
    } catch (sdkErr) {
      navigateToOrder(order, {
        paymentError:
          sdkErr?.message ||
          'Unable to load Razorpay Checkout. You can retry payment from your order page before the reservation expires.',
        guestTokenWarning: tokenWarning,
        guestTokenInMemory: tokenWarning ? guestToken : null,
      });
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || hasIssues || items.length === 0) return;

    setFormError('');
    setStatusMessage('');

    const validation = validateCheckoutForm({
      isAuthenticated,
      paymentMethod,
      pickupNotes,
      guest: guestContact,
    });
    setFieldErrors(validation.errors);
    if (!validation.valid) return;

    submittingRef.current = true;
    setSubmitting(true);

    try {
      let order = null;
      let guestToken = null;
      let tokenWarning = null;

      // Reuse already-created local order if matching fingerprint exists in this tab view
      if (
        pendingOrderRef.current.fingerprint === fingerprint &&
        pendingOrderRef.current.order
      ) {
        order = pendingOrderRef.current.order;
        guestToken = pendingOrderRef.current.guestToken;
      } else {
        setStatusMessage('Creating your pickup order...');
        const { key: idempotencyKey } = await getOrPersistCheckoutIdempotencyKey(fingerprint);

        const orderRes = await createOrder({
          paymentMethod: validation.values.paymentMethod,
          pickupNotes: validation.values.pickupNotes,
          items: isAuthenticated ? undefined : items,
          guest: isAuthenticated ? undefined : validation.values.guest,
          idempotencyKey,
          isAuthenticated,
        });

        order = orderRes.data?.order;
        guestToken = orderRes.data?.guestAccessToken || null;

        if (!order) {
          throw new Error('Unexpected response while creating your order. Please try again.');
        }

        pendingOrderRef.current = { fingerprint, order, guestToken };

        if (isAuthenticated) {
          await refreshCart();
          // Retire persisted key only after order response is handled
          clearCheckoutIdempotencyKey(idempotencyKey);
        } else {
          // Persist tab-scoped guest access token BEFORE clearing guest cart and retiring key
          const persisted = guestToken ? saveGuestOrderToken(order.orderNumber, guestToken) : false;
          if (persisted) {
            await clearCart();
            clearCheckoutIdempotencyKey(idempotencyKey);
          } else {
            tokenWarning =
              'Your browser blocked tab storage for guest order access. Keep this page open to check your order status, and check your confirmation email.';
          }
        }
      }

      if (validation.values.paymentMethod === 'PAY_AT_STORE') {
        notify(`Order ${order.orderNumber} reserved for in-store pickup.`, { tone: 'success' });
        navigateToOrder(order, {
          guestTokenWarning: tokenWarning,
          guestTokenInMemory: tokenWarning ? guestToken : null,
        });
        return;
      }

      await startRazorpayFlow(order, guestToken, tokenWarning);
    } catch (err) {
      if (mountedRef.current) {
        setFormError(getCheckoutErrorMessage(err));
        setStatusMessage('');
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  if (isInitializing || (cartLoading && items.length === 0 && !navigatingRef.current)) {
    return (
      <div className="store-container py-16">
        <LoadingState message="Preparing pickup checkout..." />
      </div>
    );
  }

  if (items.length === 0 && !navigatingRef.current && !submitting) {
    return (
      <div className="store-container py-16">
        <EmptyState
          icon={ShoppingBag}
          title="Your shopping bag is empty"
          description="Add cosmetics to your bag before proceeding to in-store pickup checkout."
        />
        <div className="mt-6 flex justify-center">
          <Link to="/products" className="text-sm font-medium text-accent hover:underline">
            Browse products
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mb-8 border-b border-border pb-6">
        <h1 className="font-display text-4xl font-semibold text-ink sm:text-5xl">
          Pickup Checkout
        </h1>
        <p className="mt-2 text-sm text-ink-muted">
          Review your items, confirm contact details, and choose Pay at Store or online payment.
        </p>
      </div>

      {hasIssues ? (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-lg border border-danger/25 bg-danger-soft/70 p-4 text-sm text-danger"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            One or more items in your bag are unavailable or exceed current stock.{' '}
            <Link to="/cart" className="font-semibold underline">
              Return to your bag
            </Link>{' '}
            to adjust them before checking out.
          </span>
        </div>
      ) : null}

      <form onSubmit={handleSubmit} noValidate className="grid gap-8 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          {/* Pickup policy */}
          <Card>
            <div className="flex items-start gap-3">
              <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
              <div>
                <h2 className="font-display text-2xl font-semibold text-ink">In-Store Pickup Only</h2>
                <p className="mt-1 text-sm text-ink-muted">
                  {appConfig.pickupLabel}. No shipping address is required and orders are collected
                  directly from our physical shop. Reservation hold duration is applied by the
                  store when your order is created.
                </p>
              </div>
            </div>
          </Card>

          {/* Customer / Guest contact */}
          <Card>
            <h2 className="font-display text-2xl font-semibold text-ink">Contact Details</h2>
            {isAuthenticated ? (
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-ink-muted">Name</dt>
                  <dd className="font-medium text-ink">{user?.name}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-muted">Email</dt>
                  <dd className="font-medium text-ink">{user?.email}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-muted">Phone</dt>
                  <dd className="font-medium text-ink">{user?.phone || 'Not provided'}</dd>
                </div>
              </dl>
            ) : (
              <div className="mt-4 space-y-4">
                <p className="text-xs text-ink-muted">
                  Checking out as a guest. Already have an account?{' '}
                  <Link
                    to="/login"
                    state={{ from: '/checkout' }}
                    className="font-medium text-accent hover:underline"
                  >
                    Sign in
                  </Link>
                </p>
                <Input
                  label="Full name"
                  name="guestName"
                  type="text"
                  autoComplete="name"
                  required
                  value={guestName}
                  onChange={(e) => {
                    setGuestName(e.target.value);
                    if (fieldErrors['guest.name']) {
                      setFieldErrors((prev) => ({ ...prev, 'guest.name': '' }));
                    }
                  }}
                  error={fieldErrors['guest.name']}
                  disabled={submitting}
                  placeholder="Asha Verma"
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Input
                    label="Email"
                    name="guestEmail"
                    type="email"
                    autoComplete="email"
                    required
                    value={guestEmail}
                    onChange={(e) => {
                      setGuestEmail(e.target.value);
                      if (fieldErrors['guest.email']) {
                        setFieldErrors((prev) => ({ ...prev, 'guest.email': '' }));
                      }
                    }}
                    error={fieldErrors['guest.email']}
                    disabled={submitting}
                    placeholder="you@example.com"
                  />
                  <Input
                    label="Phone number"
                    name="guestPhone"
                    type="tel"
                    autoComplete="tel"
                    required
                    value={guestPhone}
                    onChange={(e) => {
                      setGuestPhone(e.target.value);
                      if (fieldErrors['guest.phone']) {
                        setFieldErrors((prev) => ({ ...prev, 'guest.phone': '' }));
                      }
                    }}
                    error={fieldErrors['guest.phone']}
                    hint="10 to 15 digits, optional leading +."
                    disabled={submitting}
                    placeholder="+919876543210"
                  />
                </div>
              </div>
            )}

            <div className="mt-5">
              <label htmlFor="pickup-notes" className="mb-1.5 block text-sm font-medium text-ink">
                Pickup notes (optional)
              </label>
              <textarea
                id="pickup-notes"
                name="pickupNotes"
                rows={3}
                maxLength={MAX_PICKUP_NOTES_LENGTH}
                value={pickupNotes}
                onChange={(e) => {
                  setPickupNotes(e.target.value);
                  if (fieldErrors.pickupNotes) {
                    setFieldErrors((prev) => ({ ...prev, pickupNotes: '' }));
                  }
                }}
                disabled={submitting}
                placeholder="Any notes for store staff when collecting your order"
                className="block w-full rounded-md border border-border bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-subtle"
              />
              <div className="mt-1 flex justify-between text-xs">
                {fieldErrors.pickupNotes ? (
                  <span role="alert" className="text-danger">
                    {fieldErrors.pickupNotes}
                  </span>
                ) : (
                  <span className="text-ink-muted">Optional collection instructions.</span>
                )}
                <span className="text-ink-muted">
                  {pickupNotes.length}/{MAX_PICKUP_NOTES_LENGTH}
                </span>
              </div>
            </div>
          </Card>

          {/* Payment method */}
          <Card>
            <h2 className="font-display text-2xl font-semibold text-ink">Payment Method</h2>
            <fieldset className="mt-4 space-y-3" disabled={submitting}>
              <legend className="sr-only">Choose a payment method</legend>

              <label
                className={`flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors ${
                  paymentMethod === 'PAY_AT_STORE'
                    ? 'border-accent bg-accent-soft/40'
                    : 'border-border bg-surface hover:bg-subtle/50'
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="PAY_AT_STORE"
                  checked={paymentMethod === 'PAY_AT_STORE'}
                  onChange={() => setPaymentMethod('PAY_AT_STORE')}
                  className="mt-1 h-4 w-4 text-accent focus:ring-accent"
                />
                <div className="flex-1">
                  <div className="flex items-center gap-2 font-medium text-ink">
                    <Store className="h-4 w-4 text-accent" aria-hidden="true" />
                    <span>Pay at Store</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">
                    Reserve your items now and pay at the physical shop counter during pickup.
                  </p>
                </div>
              </label>

              <label
                className={`flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors ${
                  paymentMethod === 'RAZORPAY'
                    ? 'border-accent bg-accent-soft/40'
                    : 'border-border bg-surface hover:bg-subtle/50'
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="RAZORPAY"
                  checked={paymentMethod === 'RAZORPAY'}
                  onChange={() => setPaymentMethod('RAZORPAY')}
                  className="mt-1 h-4 w-4 text-accent focus:ring-accent"
                />
                <div className="flex-1">
                  <div className="flex items-center gap-2 font-medium text-ink">
                    <CreditCard className="h-4 w-4 text-accent" aria-hidden="true" />
                    <span>Pay Online (Razorpay)</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">
                    Complete payment securely via Razorpay Checkout. Final confirmation occurs once
                    the payment provider confirms capture.
                  </p>
                </div>
              </label>
            </fieldset>
            {fieldErrors.paymentMethod ? (
              <p role="alert" className="mt-2 text-xs text-danger">
                {fieldErrors.paymentMethod}
              </p>
            ) : null}
          </Card>
        </div>

        {/* Summary */}
        <Card className="h-fit">
          <h2 className="font-display text-2xl font-semibold text-ink">Order Summary</h2>
          <ul className="mt-4 divide-y divide-border text-sm">
            {items.map((item) => (
              <li key={item.variantId} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{item.name}</p>
                  {item.variantLabel ? (
                    <p className="text-xs text-ink-muted">{item.variantLabel}</p>
                  ) : null}
                  <p className="text-xs text-ink-muted">Qty: {item.quantity}</p>
                </div>
                <span className="shrink-0 font-medium text-ink">
                  {Number.isInteger(item.lineTotalPaise) ? formatInr(item.lineTotalPaise) : '—'}
                </span>
              </li>
            ))}
          </ul>

          <dl className="mt-4 space-y-2 border-t border-border pt-4 text-sm">
            <div className="flex items-center justify-between border-b border-border pb-3 text-base font-semibold text-ink">
              <dt>Items subtotal ({itemCount})</dt>
              <dd>{formatInr(subtotalPaise)}</dd>
            </div>
            <div className="flex items-center justify-between pt-1 text-ink-muted">
              <dt>Tax &amp; final payable total</dt>
              <dd>Calculated by server</dd>
            </div>
            <div className="flex items-center justify-between text-ink-muted">
              <dt>Payment method</dt>
              <dd className="font-medium text-ink">
                {paymentMethod === 'RAZORPAY' ? 'Pay Online (Razorpay)' : 'Pay at Store'}
              </dd>
            </div>
          </dl>

          <p className="mt-3 text-xs leading-relaxed text-ink-muted">
            Applicable tax and the final payable total in INR are calculated authoritatively by the
            server when your order is created.
          </p>

          {formError ? (
            <div
              role="alert"
              className="mt-4 rounded-md border border-danger/25 bg-danger-soft/70 px-3.5 py-2.5 text-xs text-danger"
            >
              {formError}
            </div>
          ) : null}

          {statusMessage ? (
            <p className="mt-3 text-xs font-medium text-accent">{statusMessage}</p>
          ) : null}

          <Button
            type="submit"
            size="lg"
            className="mt-5 w-full"
            loading={submitting}
            disabled={hasIssues || items.length === 0}
          >
            {paymentMethod === 'RAZORPAY' ? 'Place Order & Pay Online' : 'Place Pickup Order'}
          </Button>

          <div className="mt-4 text-center">
            <Link to="/cart" className="text-xs font-medium text-ink-muted hover:text-accent">
              &larr; Back to shopping bag
            </Link>
          </div>
        </Card>
      </form>
    </div>
  );
}
