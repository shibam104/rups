import Razorpay from 'razorpay';
import {
  getEnv,
  MAX_RAZORPAY_TIMEOUT_MS,
  MIN_RAZORPAY_TIMEOUT_MS,
} from './env.js';
import { logger } from './logger.js';

let client = null;

export class RazorpayTimeoutError extends Error {
  constructor(operationName, timeoutMs, cause) {
    super(`Razorpay operation "${operationName}" timed out after ${timeoutMs}ms`);
    this.name = 'RazorpayTimeoutError';
    this.code = 'RAZORPAY_TIMEOUT';
    this.isTimeout = true;
    this.operationName = operationName;
    this.timeoutMs = timeoutMs;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export function getRazorpayTimeoutMs() {
  const timeoutMs = getEnv().RAZORPAY_TIMEOUT_MS;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < MIN_RAZORPAY_TIMEOUT_MS ||
    timeoutMs > MAX_RAZORPAY_TIMEOUT_MS
  ) {
    throw new Error(
      `Invalid RAZORPAY_TIMEOUT_MS (${String(timeoutMs)}): must be an integer between ${MIN_RAZORPAY_TIMEOUT_MS} and ${MAX_RAZORPAY_TIMEOUT_MS} ms`
    );
  }
  return timeoutMs;
}

/**
 * Returns the lazily initialized Razorpay SDK client with an explicit Axios
 * timeout applied to client.api.rq.defaults.timeout so real HTTP requests across
 * all SDK callers (orders, refunds, reconciliation) cannot hang indefinitely.
 */
export function getRazorpayClient() {
  const env = getEnv();
  const timeoutMs = getRazorpayTimeoutMs();
  if (!client) {
    const instance = new Razorpay({
      key_id: env.RAZORPAY_KEY_ID,
      key_secret: env.RAZORPAY_KEY_SECRET,
    });
    if (!instance?.api?.rq?.defaults) {
      throw new Error(
        'Razorpay SDK HTTP client (api.rq.defaults) is unavailable; refusing to run without an explicit provider timeout'
      );
    }
    instance.api.rq.defaults.timeout = timeoutMs;
    client = instance;
  } else if (client.api?.rq?.defaults && client.api.rq.defaults.timeout !== timeoutMs) {
    client.api.rq.defaults.timeout = timeoutMs;
  }
  return client;
}

/**
 * Enforces an operation-level deadline around a Razorpay SDK invocation.
 *
 * NOTE: razorpay@2.9.9 does not expose per-call AbortSignal cancellation, so a
 * timed-out request may still complete at Razorpay. When the deadline fires
 * first, this helper:
 *  - rejects promptly with RazorpayTimeoutError (no statusCode => ambiguous),
 *  - observes the underlying promise to prevent UnhandledPromiseRejection, and
 *  - invokes onLateResolve/onLateReject so late provider responses can be
 *    captured for reconciliation without overwriting newer payment state.
 */
export async function runWithRazorpayTimeout(
  invoke,
  { timeoutMs, operationName = 'razorpay.request', onLateResolve, onLateReject } = {}
) {
  const effectiveTimeoutMs = timeoutMs ?? getRazorpayTimeoutMs();
  if (!Number.isFinite(effectiveTimeoutMs) || effectiveTimeoutMs <= 0) {
    throw new Error(`Invalid timeoutMs for ${operationName}: ${String(effectiveTimeoutMs)}`);
  }

  let timer = null;
  let settled = false;
  let timedOut = false;

  const providerPromise = Promise.resolve().then(() => invoke());

  providerPromise.then(
    (value) => {
      if (timedOut && typeof onLateResolve === 'function') {
        Promise.resolve()
          .then(() => onLateResolve(value))
          .catch((hookErr) => {
            logger.error(
              { operationName, err: String(hookErr?.message || hookErr).slice(0, 240) },
              'Failed to run Razorpay late-resolution handler'
            );
          });
      }
    },
    (err) => {
      if (timedOut) {
        if (typeof onLateReject === 'function') {
          Promise.resolve()
            .then(() => onLateReject(err))
            .catch((hookErr) => {
              logger.error(
                { operationName, err: String(hookErr?.message || hookErr).slice(0, 240) },
                'Failed to run Razorpay late-rejection handler'
              );
            });
        } else {
          logger.warn(
            {
              operationName,
              code: err?.code,
              err: String(err?.message || err).slice(0, 240),
            },
            'Timed-out Razorpay call subsequently rejected'
          );
        }
      }
    }
  );

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (!settled) {
        timedOut = true;
        reject(new RazorpayTimeoutError(operationName, effectiveTimeoutMs));
      }
    }, effectiveTimeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  });

  try {
    return await Promise.race([providerPromise, timeoutPromise]);
  } finally {
    settled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

export function resetRazorpayClient() {
  client = null;
}
