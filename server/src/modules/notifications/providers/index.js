import { getEnv } from '../../../config/env.js';
import { createResendProvider } from './resend.provider.js';

let cachedProvider = null;
let cachedProviderName = null;

export function getEmailProvider() {
  const env = getEnv();
  if (!cachedProvider || cachedProviderName !== env.EMAIL_PROVIDER) {
    cachedProviderName = env.EMAIL_PROVIDER;
    cachedProvider = createResendProvider();
  }
  return cachedProvider;
}

export function resetEmailProviderCache() {
  cachedProvider = null;
  cachedProviderName = null;
}
