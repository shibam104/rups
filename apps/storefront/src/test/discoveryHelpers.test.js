import { describe, expect, it, vi } from 'vitest';
import { formatPriceRange, rupeesToPaise } from '../lib/format.js';
import { apiClient } from '../services/apiClient.js';
import { getProductBySlug, listProducts } from '../features/products/productService.js';

describe('price helpers & productService (Milestone 4B)', () => {
  it('converts rupee strings to exact integer paise without floating-point drift', () => {
    expect(rupeesToPaise('')).toBeUndefined();
    expect(rupeesToPaise('   ')).toBeUndefined();
    expect(rupeesToPaise('0')).toBe(0);
    expect(rupeesToPaise('499')).toBe(49900);
    expect(rupeesToPaise('19.99')).toBe(1999);
    expect(rupeesToPaise('12.5')).toBe(1250);
    expect(rupeesToPaise('12.50')).toBe(1250);
    expect(rupeesToPaise('-10')).toBeNull();
    expect(rupeesToPaise('10.999')).toBeNull();
    expect(rupeesToPaise('abc')).toBeNull();
  });

  it('formats single prices and min-max price ranges accurately in INR', () => {
    expect(formatPriceRange(49900, 49900)).toContain('499.00');
    expect(formatPriceRange(49900, 49900)).not.toContain('–');
    const range = formatPriceRange(49900, 89900);
    expect(range).toContain('499.00');
    expect(range).toContain('899.00');
    expect(range).toContain('–');
    expect(formatPriceRange(null, null)).toBe('Price unavailable');
  });

  it('passes exact backend query parameters from listProducts and encodes slug in getProductBySlug', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({ data: [], pagination: null });

    await listProducts({
      q: 'matte',
      category: 'lips',
      brand: 'atelier',
      minPrice: 25000,
      maxPrice: 99900,
      inStock: true,
      sort: 'price_asc',
      page: 2,
      limit: 12,
    });

    expect(getSpy).toHaveBeenCalledWith(
      '/products',
      expect.objectContaining({
        skipAuthRefresh: true,
        query: {
          q: 'matte',
          category: 'lips',
          brand: 'atelier',
          minPrice: 25000,
          maxPrice: 99900,
          inStock: 'true',
          sort: 'price_asc',
          page: 2,
          limit: 12,
        },
      })
    );

    await getProductBySlug('velvet-matte-lip');
    expect(getSpy).toHaveBeenCalledWith(
      '/products/velvet-matte-lip',
      expect.objectContaining({ skipAuthRefresh: true })
    );

    getSpy.mockRestore();
  });
});
