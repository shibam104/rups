import { apiClient } from '../../services/apiClient.js';

export async function registerCustomer({ name, email, phone, password }, signal = undefined) {
  const payload = { name, email, password };
  if (phone) {
    payload.phone = phone;
  }
  return apiClient.post('/auth/storefront/register', payload, { signal, skipAuthRefresh: true });
}

export async function loginCustomer({ email, password }, signal = undefined) {
  return apiClient.post('/auth/storefront/login', { email, password }, { signal, skipAuthRefresh: true });
}

export async function logoutCustomer(signal = undefined) {
  return apiClient.post('/auth/storefront/logout', undefined, {
    signal,
    skipAuthRefresh: true,
    headers: { 'X-Requested-With': 'fetch' },
  });
}

export async function refreshCustomerSession() {
  return apiClient.refreshSession({ notifyOnFailure: false });
}

export async function fetchCurrentUser(signal = undefined) {
  return apiClient.get('/auth/storefront/me', { signal });
}

export async function updateCustomerProfile({ name, phone }, signal = undefined) {
  return apiClient.patch('/auth/storefront/me', { name, phone }, { signal });
}

export async function changeCustomerPassword({ currentPassword, newPassword }, signal = undefined) {
  return apiClient.post('/auth/storefront/change-password', { currentPassword, newPassword }, { signal });
}
