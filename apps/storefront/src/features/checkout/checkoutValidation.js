const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^\+?[0-9]{10,15}$/;

export const PAYMENT_METHODS = Object.freeze(['PAY_AT_STORE', 'RAZORPAY']);
export const MAX_PICKUP_NOTES_LENGTH = 500;

export function validateCheckoutForm({
  isAuthenticated,
  paymentMethod,
  pickupNotes = '',
  guest = { name: '', email: '', phone: '' },
}) {
  const errors = {};

  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    errors.paymentMethod = 'Select a valid payment method.';
  }

  const cleanNotes = typeof pickupNotes === 'string' ? pickupNotes.trim() : '';
  if (cleanNotes.length > MAX_PICKUP_NOTES_LENGTH) {
    errors.pickupNotes = `Pickup notes cannot exceed ${MAX_PICKUP_NOTES_LENGTH} characters.`;
  }

  let cleanGuest = null;
  if (!isAuthenticated) {
    const name = String(guest?.name || '').trim();
    const email = String(guest?.email || '').trim().toLowerCase();
    const phone = String(guest?.phone || '').trim();

    if (!name) {
      errors['guest.name'] = 'Full name is required.';
    } else if (name.length < 2) {
      errors['guest.name'] = 'Name must be at least 2 characters.';
    } else if (name.length > 100) {
      errors['guest.name'] = 'Name cannot exceed 100 characters.';
    }

    if (!email) {
      errors['guest.email'] = 'Email is required.';
    } else if (!EMAIL_REGEX.test(email) || email.length > 160) {
      errors['guest.email'] = 'Enter a valid email address.';
    }

    if (!phone) {
      errors['guest.phone'] = 'Phone number is required.';
    } else if (!PHONE_REGEX.test(phone)) {
      errors['guest.phone'] = 'Phone number must be 10 to 15 digits (optional leading +).';
    }

    cleanGuest = { name, email, phone };
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    values: {
      paymentMethod,
      pickupNotes: cleanNotes,
      guest: cleanGuest,
    },
  };
}

export function getCheckoutErrorMessage(err) {
  const code = err?.code;
  switch (code) {
    case 'CART_EMPTY':
      return 'Your shopping bag is empty. Add items before checking out.';
    case 'VARIANT_UNAVAILABLE':
    case 'PRODUCT_UNAVAILABLE':
      return 'One or more items in your bag are no longer available. Please review your bag.';
    case 'INSUFFICIENT_STOCK':
      return err.message || 'One or more items do not have enough stock available for pickup.';
    case 'GUEST_PICKUP_LIMIT_REACHED':
      return (
        err.message ||
        'You have reached the maximum number of active Pay-at-Store reservations for this contact.'
      );
    case 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD':
      return 'Your checkout details changed since the previous attempt. Please review your order and submit again.';
    case 'PAYMENT_INITIATION_IN_PROGRESS':
      return 'Payment initiation is already in progress for this order. Please wait a moment and check your order status.';
    case 'PAYMENT_INITIATION_PENDING_RECONCILIATION':
    case 'PAYMENT_INITIATION_AMBIGUOUS':
      return 'We could not confirm whether the payment request reached our provider. Do not create a new order — check your order status while we reconcile it.';
    case 'PAYMENT_GATEWAY_ERROR':
      return 'Payment could not be started with Razorpay. Any reserved stock has been released so you can review your bag and try again.';
    case 'RESERVATION_EXPIRED':
      return 'This order reservation has expired. Please return to your bag and place a new order.';
    case 'INVALID_PAYMENT_SIGNATURE':
      return 'We could not verify the payment response. Do not pay again — check your order status or contact the store.';
    case 'PAYMENT_ID_CONFLICT':
      return 'Another payment attempt is already linked to this order. Please contact the store for assistance.';
    case 'NETWORK_ERROR':
      return 'A network error interrupted the request. Do not change your bag — retry safely using the same button to avoid duplicate orders.';
    default:
      if (err?.isNetworkError) {
        return 'A network error interrupted the request. You can safely retry without creating a duplicate order.';
      }
      if (err?.status >= 500) {
        return 'Our store service encountered a temporary error. Please wait a moment and try again.';
      }
      return err?.message || 'Unable to complete your request right now. Please try again.';
  }
}
