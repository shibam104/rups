import { describe, expect, it } from 'vitest';
import { readConfig } from '../lib/config.js';
import { formatInr } from '../lib/format.js';
import { clearAccessToken, getAccessToken, setAccessToken } from '../lib/tokenStore.js';

describe('format, config & in-memory tokenStore (Milestone 4A)', () => {
  it('formats integer paise into INR currency strings cleanly', () => {
    expect(formatInr(0)).toContain('0.00');
    expect(formatInr(49900)).toContain('499.00');
    expect(formatInr(123456)).toContain('1,234.56');
    expect(formatInr(NaN)).toContain('0.00');
  });

  it('normalizes trailing slashes from VITE_API_BASE_URL and supplies safe defaults', () => {
    const cfg = readConfig({
      VITE_API_BASE_URL: 'https://api.example.com/api/v1///',
      VITE_STORE_NAME: '  Rose Studio  ',
    });
    expect(cfg.apiBaseUrl).toBe('https://api.example.com/api/v1');
    expect(cfg.storeName).toBe('Rose Studio');
    expect(cfg.pickupLabel).toMatch(/pickup only/i);
  });

  it('stores access token strictly in memory without persisting to browser storage', () => {
    expect(getAccessToken()).toBeNull();
    setAccessToken('mem-token-abc');
    expect(getAccessToken()).toBe('mem-token-abc');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    clearAccessToken();
    expect(getAccessToken()).toBeNull();
  });
});
