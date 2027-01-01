import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { clearAccessToken } from '../lib/tokenStore.js';

afterEach(() => {
  cleanup();
  clearAccessToken();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
