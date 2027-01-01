const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

let loadingPromise = null;

/**
 * Dynamically loads the official Razorpay Checkout script once.
 * Resets state on load failure so the customer can retry safely.
 */
export function loadRazorpaySdk() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout is only available in the browser.'));
  }

  if (typeof window.Razorpay === 'function') {
    return Promise.resolve(window.Razorpay);
  }

  if (loadingPromise) {
    return loadingPromise;
  }

  loadingPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`);
    if (existing) {
      const handleLoad = () => {
        if (typeof window.Razorpay === 'function') {
          resolve(window.Razorpay);
        } else {
          loadingPromise = null;
          reject(new Error('Razorpay Checkout failed to initialize.'));
        }
      };
      const handleError = () => {
        existing.remove();
        loadingPromise = null;
        reject(new Error('Unable to load Razorpay Checkout. Please check your connection and try again.'));
      };
      existing.addEventListener('load', handleLoad, { once: true });
      existing.addEventListener('error', handleError, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (typeof window.Razorpay === 'function') {
        resolve(window.Razorpay);
      } else {
        script.remove();
        loadingPromise = null;
        reject(new Error('Razorpay Checkout failed to initialize.'));
      }
    };
    script.onerror = () => {
      script.remove();
      loadingPromise = null;
      reject(new Error('Unable to load Razorpay Checkout. Please check your connection and try again.'));
    };

    document.head.appendChild(script);
  });

  return loadingPromise;
}

/**
 * Opens Razorpay Checkout using strictly server-returned configuration.
 * Never passes client-calculated amounts or secrets.
 */
export async function openRazorpayCheckout({
  keyId,
  razorpayOrderId,
  amountPaise,
  currency = 'INR',
  storeName,
  orderNumber,
  customer = {},
  onSuccess,
  onDismiss,
  onFailure,
}) {
  const RazorpayConstructor = await loadRazorpaySdk();

  const options = {
    key: keyId,
    amount: amountPaise,
    currency,
    name: storeName,
    description: `Order ${orderNumber}`,
    order_id: razorpayOrderId,
    prefill: {
      name: customer?.name || '',
      email: customer?.email || '',
      contact: customer?.phone || '',
    },
    modal: {
      ondismiss: () => {
        if (typeof onDismiss === 'function') {
          onDismiss();
        }
      },
    },
    handler: (response) => {
      if (typeof onSuccess === 'function') {
        onSuccess(response);
      }
    },
  };

  const instance = new RazorpayConstructor(options);
  if (typeof instance.on === 'function' && typeof onFailure === 'function') {
    instance.on('payment.failed', (response) => onFailure(response));
  }
  instance.open();
  return instance;
}

export function __resetRazorpayLoaderForTests() {
  loadingPromise = null;
}
