import { apiClient } from '../../services/apiClient.js';

/**
 * Admin-only Store Settings API wrappers matching `server/src/modules/settings/settings.routes.js`.
 */
export function fetchSettings({ signal } = {}) {
  return apiClient.get('/admin/settings', { signal });
}

export function updateSettings(payload) {
  return apiClient.patch('/admin/settings', payload);
}
