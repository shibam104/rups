import { apiClient } from '../../services/apiClient.js';

export async function loginRequest({ email, password }, signal = undefined) {
  return apiClient.post('/auth/admin/login', { email, password }, { signal, skipAuthRefresh: true });
}

export async function refreshRequest() {
  return apiClient.refreshSession({ notifyOnFailure: false });
}

export async function fetchCurrentUser(signal = undefined) {
  return apiClient.get('/auth/admin/me', { signal, skipAuthRefresh: true });
}

export async function logoutRequest(signal = undefined) {
  return apiClient.post('/auth/admin/logout', undefined, {
    signal,
    skipAuthRefresh: true,
    headers: { 'X-Requested-With': 'fetch' },
  });
}
