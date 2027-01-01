import { describe, expect, it } from 'vitest';
import {
  buildCategoryHierarchy,
  buildOptionComboKey,
  paiseToRupeesInput,
  rupeesToPaise,
  slugify,
  validateImageRef,
  validateSwatchHex,
} from '../features/catalog/catalogUtils.js';

describe('catalogUtils (Phase 5C)', () => {
  it('converts INR strings to exact integer paise without floating-point drift', () => {
    expect(rupeesToPaise('19.99')).toEqual({ paise: 1999, error: '' });
    expect(rupeesToPaise('599')).toEqual({ paise: 59900, error: '' });
    expect(rupeesToPaise('599.5')).toEqual({ paise: 59950, error: '' });
    expect(rupeesToPaise('0').paise).toBeNull();
    expect(rupeesToPaise('0').error).toMatch(/greater than/i);
    expect(rupeesToPaise('-10').error).toMatch(/nonnegative/i);
    expect(rupeesToPaise('12.345').error).toMatch(/2 decimal places/i);
    expect(rupeesToPaise('1e4').error).toMatch(/nonnegative/i);
    expect(rupeesToPaise('', { required: false })).toEqual({ paise: null, error: '' });
    expect(paiseToRupeesInput(1999)).toBe('19.99');
    expect(paiseToRupeesInput(59900)).toBe('599.00');
  });

  it('builds category hierarchy order and collects full descendant sets', () => {
    const categories = [
      { id: 'c1', name: 'Makeup', slug: 'makeup', parentId: null, sortOrder: 1, isActive: true },
      { id: 'c2', name: 'Lips', slug: 'lips', parentId: 'c1', sortOrder: 1, isActive: true },
      { id: 'c3', name: 'Matte Lipsticks', slug: 'matte-lipsticks', parentId: 'c2', sortOrder: 1, isActive: true },
      { id: 'c4', name: 'Skincare', slug: 'skincare', parentId: null, sortOrder: 2, isActive: true },
    ];
    const { ordered, descendantsById } = buildCategoryHierarchy(categories);
    expect(ordered.map((c) => [c.id, c.depth])).toEqual([
      ['c1', 0],
      ['c2', 1],
      ['c3', 2],
      ['c4', 0],
    ]);
    expect(Array.from(descendantsById.get('c1')).sort()).toEqual(['c2', 'c3']);
    expect(Array.from(descendantsById.get('c2'))).toEqual(['c3']);
    expect(Array.from(descendantsById.get('c3'))).toEqual([]);
  });

  it('slugifies names, validates swatch hex, image URLs, and case-insensitive option combos', () => {
    expect(slugify('Velvet Matte Lipstick!')).toBe('velvet-matte-lipstick');
    expect(validateSwatchHex('#9c4a52')).toEqual({ value: '#9C4A52', error: '' });
    expect(validateSwatchHex('red').error).toMatch(/hex/i);

    expect(
      validateImageRef(
        { url: 'http://res.cloudinary.com/demo/image/upload/a.jpg', publicId: 'a' },
        { requireCloudinaryUploadUrl: true }
      ).error
    ).toMatch(/HTTPS/i);
    expect(
      validateImageRef(
        { url: 'https://example.com/a.jpg', publicId: 'a' },
        { requireCloudinaryUploadUrl: true }
      ).error
    ).toMatch(/res\.cloudinary\.com/i);

    expect(buildOptionComboKey(['Shade', 'Size'], { Shade: 'Ruby', Size: '4g' })).toBe(
      buildOptionComboKey(['Size', 'Shade'], { Shade: 'ruby', Size: '4G' })
    );
  });
});
