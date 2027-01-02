import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { routeDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as productService from '../features/products/productService.js';
import * as cartService from '../features/cart/cartService.js';
import { loadGuestCart } from '../features/cart/guestCartStorage.js';
import { setAccessToken } from '../lib/tokenStore.js';

const V1 = '000000000000000000000001';
const V2 = '000000000000000000000002';

const CUSTOMER = {
  id: 'cust-1',
  name: 'Asha Verma',
  email: 'asha@example.com',
  phone: '+919876543210',
  role: 'customer',
};

function renderAt(path, { autoRestore = false } = {}) {
  const router = createMemoryRouter(routeDefinitions, { initialEntries: [path] });
  return {
    router,
    ...render(
      <FeedbackProvider>
        <CartProvider>
          <AuthProvider autoRestore={autoRestore}>
            <RouterProvider router={router} />
          </AuthProvider>
        </CartProvider>
      </FeedbackProvider>
    ),
  };
}

describe('ProductDetail Add to Bag & CartPage UI (Sign-In Required)', () => {
  afterEach(() => {
    setAccessToken(null);
    vi.restoreAllMocks();
  });

  it('redirects logged-out shoppers to /login from ProductDetailPage without adding to guest cart and disables out-of-stock variants', async () => {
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

    const { router } = renderAt('/products/cloud-blush');
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Cloud Blush' })).toBeInTheDocument();
    });

    // Out-of-stock shade disabled
    expect(screen.getByRole('button', { name: /Berry/i })).toBeDisabled();

    // Clicking "Sign In to Add to Bag" redirects to /login and leaves guest cart empty
    fireEvent.click(screen.getByRole('button', { name: /sign in to add to bag/i }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/login');
    });
    expect(loadGuestCart()).toEqual([]);
    expect(screen.queryByTestId('header-cart-count')).not.toBeInTheDocument();
  });

  it('renders authenticated CartPage items, availability warning, quantity updates, remove, and clear-bag confirmation', async () => {
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('auth-jwt');
      return { status: 'authenticated', accessToken: 'auth-jwt', user: CUSTOMER, error: null };
    });

    let serverItems = [
      { variantId: V1, quantity: 2 },
      { variantId: V2, quantity: 1 },
    ];

    const buildCartResponse = () => ({
      data: {
        items: serverItems.map((e) =>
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
        subtotalPaise: serverItems
          .filter((e) => e.variantId === V1)
          .reduce((s, e) => s + 70000 * e.quantity, 0),
        itemCount: serverItems.reduce((s, e) => s + e.quantity, 0),
        cartVersion: 1,
      },
    });

    vi.spyOn(cartService, 'fetchServerCart').mockImplementation(async () => buildCartResponse());
    vi.spyOn(cartService, 'updateServerCartItem').mockImplementation(async (variantId, quantity) => {
      serverItems = serverItems.map((i) => (i.variantId === variantId ? { ...i, quantity } : i));
      return buildCartResponse();
    });
    vi.spyOn(cartService, 'removeServerCartItem').mockImplementation(async (variantId) => {
      serverItems = serverItems.filter((i) => i.variantId !== variantId);
      return buildCartResponse();
    });
    vi.spyOn(cartService, 'clearServerCart').mockImplementation(async () => {
      serverItems = [];
      return buildCartResponse();
    });

    renderAt('/cart', { autoRestore: true });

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
  });
});
