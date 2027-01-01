import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/apiClient.js';
import { hydrateGuestCartItems } from '../features/cart/cartService.js';

const V1 = '000000000000000000000001';
const V2 = '000000000000000000000002';
const V3 = '000000000000000000000003';
const V4 = '000000000000000000000004';
const V5 = '000000000000000000000005';

describe('hydrateGuestCartItems via public batch lookup (Milestone 4C.1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns empty cart without issuing any request when guest cart is empty', async () => {
    const postSpy = vi.spyOn(apiClient, 'post');
    const getSpy = vi.spyOn(apiClient, 'get');

    const result = await hydrateGuestCartItems([]);
    expect(result).toEqual({ items: [], subtotalPaise: 0, itemCount: 0, cartVersion: 0 });
    expect(postSpy).not.toHaveBeenCalled();
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('hydrates multiple variants (including catalog items beyond 500) in one batch POST without trusting client fields', async () => {
    const controller = new AbortController();
    const getSpy = vi.spyOn(apiClient, 'get');
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({
      data: {
        items: [
          {
            productId: 'p505',
            name: 'Deep Catalog Lip Oil',
            slug: 'deep-catalog-lip-oil',
            variantId: V1,
            sku: 'OIL-505',
            label: 'Rose Glaze',
            optionValues: { Shade: 'Rose Glaze' },
            images: [{ url: 'https://res.cloudinary.com/demo/image/upload/v1/v1.jpg' }],
            productImages: [{ url: 'https://res.cloudinary.com/demo/image/upload/v1/p1.jpg' }],
            imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/v1.jpg',
            unitPricePaise: 64900,
            availableQuantity: 7,
            isAvailable: true,
            inStock: true,
          },
          {
            productId: 'p2',
            name: 'Velvet Liner',
            slug: 'velvet-liner',
            variantId: V2,
            sku: 'LIN-02',
            label: 'Espresso',
            optionValues: { Shade: 'Espresso' },
            images: [],
            productImages: [{ url: 'https://res.cloudinary.com/demo/image/upload/v1/p2.jpg' }],
            imageUrl: null,
            unitPricePaise: 30000,
            availableQuantity: 1,
            isAvailable: true,
            inStock: true,
          },
          {
            productId: 'p3',
            name: 'Pressed Powder',
            slug: 'pressed-powder',
            variantId: V3,
            sku: 'PWD-03',
            label: 'Sand',
            optionValues: { Shade: 'Sand' },
            images: [],
            productImages: [],
            imageUrl: null,
            unitPricePaise: 50000,
            availableQuantity: 0,
            isAvailable: true,
            inStock: false,
          },
        ],
        unavailableVariantIds: [V4],
      },
    });

    const result = await hydrateGuestCartItems(
      [
        // Untrusted extra fields injected locally must never be forwarded or used
        { variantId: V1, quantity: 2, pricePaise: 1, name: 'Fake Name', availableQuantity: 999 },
        { variantId: V2, quantity: 3 }, // exceeds availableQuantity=1 -> inStock: false
        { variantId: V3, quantity: 1 }, // active, availableQuantity=0 -> inStock: false
        { variantId: V4, quantity: 1 }, // explicitly unavailable
        { variantId: V5, quantity: 2 }, // omitted from response -> treated as unavailable
      ],
      controller.signal
    );

    expect(getSpy).not.toHaveBeenCalled();
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith(
      '/products/variants/lookup',
      { variantIds: [V1, V2, V3, V4, V5] },
      { signal: controller.signal, skipAuthRefresh: true }
    );

    expect(result.itemCount).toBe(9);
    // Subtotal uses ONLY server unitPricePaise for available items: (64900*2) + (30000*3) + (50000*1)
    expect(result.subtotalPaise).toBe(269800);

    expect(result.items[0]).toMatchObject({
      productId: 'p505',
      variantId: V1,
      sku: 'OIL-505',
      name: 'Deep Catalog Lip Oil',
      slug: 'deep-catalog-lip-oil',
      variantLabel: 'Rose Glaze',
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/v1.jpg',
      unitPricePaise: 64900,
      lineTotalPaise: 129800,
      availableQuantity: 7,
      isAvailable: true,
      inStock: true,
    });

    // Falls back to productImages[0].url; active but requested > available -> inStock: false
    expect(result.items[1]).toMatchObject({
      variantId: V2,
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/p2.jpg',
      unitPricePaise: 30000,
      lineTotalPaise: 90000,
      availableQuantity: 1,
      isAvailable: true,
      inStock: false,
    });

    // Active but out of stock
    expect(result.items[2]).toMatchObject({
      variantId: V3,
      imageUrl: null,
      unitPricePaise: 50000,
      lineTotalPaise: 50000,
      availableQuantity: 0,
      isAvailable: true,
      inStock: false,
    });

    // Explicitly unavailable & omitted variants
    for (const [idx, id] of [
      [3, V4],
      [4, V5],
    ]) {
      expect(result.items[idx]).toEqual({
        productId: null,
        variantId: id,
        sku: null,
        name: 'Unavailable product',
        slug: null,
        variantLabel: null,
        optionValues: {},
        imageUrl: null,
        unitPricePaise: null,
        quantity: idx === 3 ? 1 : 2,
        lineTotalPaise: null,
        availableQuantity: 0,
        isAvailable: false,
        inStock: false,
      });
    }
  });
});
