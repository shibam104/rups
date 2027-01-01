import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { routeDefinitions } from '../app/router.jsx';
import * as productService from '../features/products/productService.js';
import * as cartService from '../features/cart/cartService.js';
import { loadGuestCart, saveGuestCart } from '../features/cart/guestCartStorage.js';

const V1 = '000000000000000000000001';
const V2 = '000000000000000000000002';

function renderAt(path) {
  const router = createMemoryRouter(routeDefinitions, { initialEntries: [path] });
  return render(
    <FeedbackProvider>
      <CartProvider>
        <AuthProvider autoRestore={false}>
          <RouterProvider router={router} />
        </AuthProvider>
      </CartProvider>
    </FeedbackProvider>
  );
}

describe('ProductDetail Add to Bag & CartPage UI (Milestone 4C)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adds selected variant from ProductDetailPage, updates header badge count, and disables out-of-stock variants', async () => {
    vi.spyOn(productService, 'getProductBySlug').mockResolvedValueOnce({
      data: {
        id: 'p1',
        name: 'Cloud Blush',
        slug: 'cloud-blush',
        description: 'Soft matte cream blush.',
        category: { id: 'c1', name: 'Cheeks', slug: 'cheeks' },
        brand: { id: 'b1', name: 'Atelier', slug: 'atelier' },
        hasVariants: true,
        optionNames: ['Shade'],
        defaultVariantId: V1,
        images: [],
        attributes: {},
        minPricePaise: 55000,
        maxPricePaise: 55000,
        inStock: true,
        variants: [
          {
            id: V1,
            sku: 'BL-01',
            label: 'Peach',
            optionValues: { Shade: 'Peach' },
            swatchHex: '#E8A598',
            pricePaise: 55000,
            mrpPaise: null,
            images: [],
            availableQuantity: 3,
            inStock: true,
          },
          {
            id: V2,
            sku: 'BL-02',
            label: 'Berry',
            optionValues: { Shade: 'Berry' },
            swatchHex: '#8E3A59',
            pricePaise: 55000,
            mrpPaise: null,
            images: [],
            availableQuantity: 0,
            inStock: false,
          },
        ],
      },
    });

    vi.spyOn(cartService, 'hydrateGuestCartItems').mockImplementation(async (entries) => ({
      items: entries.map((e) => ({
        productId: 'p1',
        variantId: e.variantId,
        name: 'Cloud Blush',
        slug: 'cloud-blush',
        variantLabel: 'Peach',
        optionValues: { Shade: 'Peach' },
        imageUrl: null,
        unitPricePaise: 55000,
        quantity: e.quantity,
        lineTotalPaise: 55000 * e.quantity,
        availableQuantity: 3,
        isAvailable: true,
        inStock: e.quantity <= 3,
      })),
      subtotalPaise: entries.reduce((s, e) => s + 55000 * e.quantity, 0),
      itemCount: entries.reduce((s, e) => s + e.quantity, 0),
      cartVersion: 0,
    }));

    renderAt('/products/cloud-blush');
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Cloud Blush' })).toBeInTheDocument();
    });

    // Out-of-stock shade disabled
    expect(screen.getByRole('button', { name: /Berry/i })).toBeDisabled();

    // Increase quantity to 2 and add to bag
    fireEvent.click(screen.getByRole('button', { name: /increase quantity/i }));
    fireEvent.click(screen.getByRole('button', { name: /add to bag/i }));

    await waitFor(() => {
      expect(screen.getByTestId('header-cart-count')).toHaveTextContent('2');
    });
    expect(loadGuestCart()).toEqual([{ variantId: V1, quantity: 2 }]);
    expect(screen.getByText(/Added 2 × Cloud Blush/i)).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('renders hydrated CartPage items, availability warning, quantity updates, remove, and clear-bag confirmation', async () => {
    saveGuestCart([
      { variantId: V1, quantity: 2 },
      { variantId: V2, quantity: 1 },
    ]);

    vi.spyOn(cartService, 'hydrateGuestCartItems').mockImplementation(async (entries) => ({
      items: entries.map((e) =>
        e.variantId === V1
          ? {
              productId: 'p1',
              variantId: V1,
              name: 'Silk Foundation',
              slug: 'silk-foundation',
              variantLabel: 'Warm Ivory',
              optionValues: { Shade: 'Warm Ivory' },
              imageUrl: null,
              unitPricePaise: 70000,
              quantity: e.quantity,
              lineTotalPaise: 70000 * e.quantity,
              availableQuantity: 5,
              isAvailable: true,
              inStock: true,
            }
          : {
              productId: null,
              variantId: V2,
              name: 'Unavailable product',
              slug: null,
              variantLabel: null,
              optionValues: {},
              imageUrl: null,
              unitPricePaise: null,
              quantity: e.quantity,
              lineTotalPaise: null,
              availableQuantity: 0,
              isAvailable: false,
              inStock: false,
            }
      ),
      subtotalPaise: entries
        .filter((e) => e.variantId === V1)
        .reduce((s, e) => s + 70000 * e.quantity, 0),
      itemCount: entries.reduce((s, e) => s + e.quantity, 0),
      cartVersion: 0,
    }));

    renderAt('/cart');

    await waitFor(() => {
      expect(screen.getByText('Silk Foundation')).toBeInTheDocument();
      expect(screen.getByText('Unavailable product')).toBeInTheDocument();
    });

    // Issue banner explains unavailable item; pickup-only shown; zero shipping mentioned
    expect(screen.getByText(/unavailable or exceed current store stock/i)).toBeInTheDocument();
    expect(screen.getAllByText(/in-store pickup only/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/1,400\.00/).length).toBeGreaterThanOrEqual(1);

    // Increase Silk Foundation quantity to 3
    fireEvent.click(screen.getByRole('button', { name: /increase quantity for silk foundation/i }));
    await waitFor(() => {
      expect(screen.getAllByText(/2,100\.00/).length).toBeGreaterThanOrEqual(1);
    });

    // Remove unavailable item
    const removeButtons = screen.getAllByRole('button', { name: /^Remove$/i });
    fireEvent.click(removeButtons[1]);
    await waitFor(() => {
      expect(screen.queryByText('Unavailable product')).not.toBeInTheDocument();
    });

    // Clear bag confirmation dialog -> empty cart state
    fireEvent.click(screen.getByRole('button', { name: /clear bag/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const dialogConfirm = screen.getAllByRole('button', { name: /clear bag/i })[1];
    fireEvent.click(dialogConfirm);

    await waitFor(() => {
      expect(screen.getByText(/Your shopping bag is empty/i)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('header-cart-count')).not.toBeInTheDocument();

    vi.restoreAllMocks();
  });
});
