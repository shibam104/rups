import { apiClient } from '../../services/apiClient.js';

export async function fetchServerCart(signal = undefined) {
  return apiClient.get('/cart', { signal });
}

export async function addServerCartItem({ variantId, quantity }, signal = undefined) {
  return apiClient.post('/cart/items', { variantId, quantity }, { signal });
}

export async function updateServerCartItem(variantId, quantity, signal = undefined) {
  return apiClient.patch(
    `/cart/items/${encodeURIComponent(variantId)}`,
    { quantity },
    { signal }
  );
}

export async function removeServerCartItem(variantId, signal = undefined) {
  return apiClient.delete(`/cart/items/${encodeURIComponent(variantId)}`, { signal });
}

export async function clearServerCart(signal = undefined) {
  return apiClient.delete('/cart', { signal });
}

export async function mergeServerCart(items, signal = undefined) {
  return apiClient.post('/cart/merge', { items }, { signal });
}

export async function lookupPublicVariants(variantIds, signal = undefined) {
  return apiClient.post(
    '/products/variants/lookup',
    { variantIds },
    { signal, skipAuthRefresh: true }
  );
}

/**
 * Hydrates minimal guest cart entries (`{ variantId, quantity }`) using the
 * public read-only batch-lookup endpoint (`POST /api/v1/products/variants/lookup`).
 * Works regardless of catalog size and never trusts localStorage for prices, names,
 * images, or stock.
 */
export async function hydrateGuestCartItems(guestItems, signal = undefined) {
  if (!Array.isArray(guestItems) || guestItems.length === 0) {
    return { items: [], subtotalPaise: 0, itemCount: 0, cartVersion: 0 };
  }

  const variantIds = [...new Set(guestItems.map((i) => i.variantId))];
  const res = await lookupPublicVariants(variantIds, signal);
  const payload = res?.data;
  const foundItems = Array.isArray(payload?.items) ? payload.items : [];
  const unavailableSet = new Set(
    (Array.isArray(payload?.unavailableVariantIds) ? payload.unavailableVariantIds : []).map((id) =>
      String(id).toLowerCase()
    )
  );
  const lookup = new Map(
    foundItems
      .filter((item) => item && typeof item.variantId === 'string')
      .map((item) => [item.variantId.toLowerCase(), item])
  );

  let subtotalPaise = 0;
  let itemCount = 0;

  const items = guestItems.map((entry) => {
    const key = entry.variantId.toLowerCase();
    const match = unavailableSet.has(key) ? null : lookup.get(key);
    if (!match || match.isAvailable !== true) {
      itemCount += entry.quantity;
      return {
        productId: null,
        variantId: entry.variantId,
        sku: null,
        name: 'Unavailable product',
        slug: null,
        variantLabel: null,
        optionValues: {},
        imageUrl: null,
        unitPricePaise: null,
        quantity: entry.quantity,
        lineTotalPaise: null,
        availableQuantity: 0,
        isAvailable: false,
        inStock: false,
      };
    }

    const availableQuantity = Number.isInteger(match.availableQuantity)
      ? Math.max(0, match.availableQuantity)
      : 0;
    const unitPricePaise = Number.isInteger(match.unitPricePaise) ? match.unitPricePaise : null;
    const lineTotalPaise = unitPricePaise !== null ? unitPricePaise * entry.quantity : null;
    if (lineTotalPaise !== null) {
      subtotalPaise += lineTotalPaise;
    }
    itemCount += entry.quantity;

    const imageUrl =
      match.imageUrl || match.images?.[0]?.url || match.productImages?.[0]?.url || null;

    return {
      productId: match.productId ?? null,
      variantId: match.variantId ?? entry.variantId,
      sku: match.sku || null,
      name: match.name || 'Product',
      slug: match.slug || null,
      variantLabel: match.label || null,
      optionValues: match.optionValues || {},
      imageUrl,
      unitPricePaise,
      quantity: entry.quantity,
      lineTotalPaise,
      availableQuantity,
      isAvailable: true,
      inStock: availableQuantity >= entry.quantity,
    };
  });

  return { items, subtotalPaise, itemCount, cartVersion: 0 };
}
