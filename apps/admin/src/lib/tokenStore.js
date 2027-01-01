/**
 * In-memory access-token holder for the admin console.
 * SECURITY: Access JWTs MUST NEVER be stored in localStorage or sessionStorage.
 * Refresh tokens remain exclusively inside the backend-managed HttpOnly cookie.
 */
let accessToken = null;
const listeners = new Set();

export function getAccessToken() {
  return accessToken;
}

export function setAccessToken(nextToken) {
  accessToken = typeof nextToken === 'string' && nextToken.length > 0 ? nextToken : null;
  for (const listener of listeners) {
    listener(accessToken);
  }
}

export function clearAccessToken() {
  setAccessToken(null);
}

export function subscribeAccessToken(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
