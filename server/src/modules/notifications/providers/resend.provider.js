import { getEnv } from '../../../config/env.js';

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs > 0) {
    return Math.min(secs * 1000, 30 * 60_000);
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), 30 * 60_000);
  }
  return 0;
}

export class EmailDeliveryError extends Error {
  constructor(code, message, { retryable = false, ambiguous = false, retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.code = code;
    this.retryable = retryable;
    this.ambiguous = ambiguous;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Isolated Resend REST adapter using Node's native fetch (zero extra SDK dependency).
 * Lazily reads configuration at send time so startup works cleanly when EMAIL_ENABLED=false.
 * Sends Resend's `Idempotency-Key` header using our deterministic local notification key,
 * though ambiguous timeouts still cannot guarantee exactly-once external delivery forever.
 */
export function createResendProvider({ fetchImpl = globalThis.fetch } = {}) {
  return {
    name: 'resend',
    async send({ to, subject, html, text, idempotencyKey }) {
      const env = getEnv();
      if (!env.EMAIL_API_KEY || !env.EMAIL_FROM_ADDRESS) {
        throw new EmailDeliveryError(
          'PROVIDER_AUTH_ERROR',
          'Email provider credentials are not configured',
          { retryable: false, ambiguous: false }
        );
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), env.EMAIL_TIMEOUT_MS);
      let response;
      try {
        response = await fetchImpl(RESEND_ENDPOINT, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.EMAIL_API_KEY}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            from: `${env.EMAIL_FROM_NAME} <${env.EMAIL_FROM_ADDRESS}>`,
            to: [to],
            subject,
            html,
            text,
          }),
          signal: controller.signal,
        });
      } catch (err) {
        const isTimeout = err?.name === 'AbortError' || err?.name === 'TimeoutError';
        throw new EmailDeliveryError(
          isTimeout ? 'PROVIDER_TIMEOUT' : 'PROVIDER_NETWORK_ERROR',
          isTimeout
            ? 'Email provider request timed out; delivery outcome is ambiguous'
            : 'Email provider network failure; delivery outcome is ambiguous',
          { retryable: true, ambiguous: true }
        );
      } finally {
        clearTimeout(timeoutId);
      }

      const status = response.status;
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }

      if (response.ok) {
        const messageId = typeof body?.id === 'string' && body.id.trim().length > 0 ? body.id.trim() : null;
        if (!messageId) {
          throw new EmailDeliveryError(
            'MALFORMED_PROVIDER_RESPONSE',
            'Email provider accepted request without returning a message id',
            { retryable: true, ambiguous: true }
          );
        }
        return { providerMessageId: messageId };
      }

      const safeMessage =
        typeof body?.message === 'string' && body.message.trim().length > 0
          ? body.message.trim().slice(0, 240)
          : `Email provider returned HTTP ${status}`;

      if (status === 429) {
        throw new EmailDeliveryError('RATE_LIMITED', safeMessage, {
          retryable: true,
          ambiguous: false,
          retryAfterMs: parseRetryAfterMs(response.headers?.get?.('retry-after')),
        });
      }

      if (status >= 500 || status === 408) {
        throw new EmailDeliveryError(`PROVIDER_HTTP_${status}`, safeMessage, {
          retryable: true,
          ambiguous: true,
        });
      }

      if (status === 401 || status === 403) {
        throw new EmailDeliveryError('PROVIDER_AUTH_ERROR', safeMessage, {
          retryable: false,
          ambiguous: false,
        });
      }

      // 400 / 422 / other definitive 4xx (invalid recipient, unverified sender, malformed payload)
      throw new EmailDeliveryError('INVALID_REQUEST_OR_RECIPIENT', safeMessage, {
        retryable: false,
        ambiguous: false,
      });
    },
  };
}
