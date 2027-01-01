const rawBaseUrl = String(
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api/v1'
).trim();

export const appConfig = Object.freeze({
  apiBaseUrl: rawBaseUrl.replace(/\/+$/, ''),
  storeName: String(import.meta.env.VITE_STORE_NAME || 'Atelier Cosmetics').trim(),
});
