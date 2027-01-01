const DEFAULT_API_BASE_URL = 'http://localhost:5000/api/v1';

function normalizeBaseUrl(rawValue) {
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  const candidate = trimmed || DEFAULT_API_BASE_URL;
  return candidate.replace(/\/+$/, '');
}

export function readConfig(env = import.meta.env) {
  const apiBaseUrl = normalizeBaseUrl(env?.VITE_API_BASE_URL);
  const storeName =
    typeof env?.VITE_STORE_NAME === 'string' && env.VITE_STORE_NAME.trim()
      ? env.VITE_STORE_NAME.trim()
      : 'Atelier Cosmetics';
  const pickupLabel =
    typeof env?.VITE_STORE_PICKUP_LABEL === 'string' && env.VITE_STORE_PICKUP_LABEL.trim()
      ? env.VITE_STORE_PICKUP_LABEL.trim()
      : 'In-store pickup only — no shipping or home delivery';

  return Object.freeze({
    apiBaseUrl,
    storeName,
    pickupLabel,
  });
}

export const appConfig = readConfig();
