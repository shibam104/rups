import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { routeDefinitions } from '../app/router.jsx';
import * as productService from '../features/products/productService.js';
import * as categoryService from '../features/categories/categoryService.js';
import * as brandService from '../features/brands/brandService.js';

function renderAt(initialPath = '/') {
  const router = createMemoryRouter(routeDefinitions, { initialEntries: [initialPath] });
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

describe('Storefront layout & routing', () => {
  it('renders pickup-only header, hero, mobile navigation drawer, and footer', () => {
    vi.spyOn(productService, 'listProducts').mockResolvedValue({ data: [], pagination: null });
    vi.spyOn(categoryService, 'listCategories').mockResolvedValue({ data: [] });
    vi.spyOn(brandService, 'listBrands').mockResolvedValue({ data: [] });

    renderAt('/');

    expect(screen.getAllByText(/in-store pickup only/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/counter pickup/i);

    const menuBtn = screen.getByRole('button', { name: /open navigation menu/i });
    fireEvent.click(menuBtn);
    expect(screen.getByRole('navigation', { name: /mobile navigation/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /close navigation menu/i }));
    expect(screen.queryByRole('navigation', { name: /mobile navigation/i })).not.toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('redirects unauthenticated /checkout to /login and routes unknown paths to 404 fallback', async () => {
    renderAt('/checkout');
    expect(await screen.findByRole('heading', { level: 1, name: /sign in/i })).toBeInTheDocument();

    renderAt('/does-not-exist');
    expect(screen.getByText(/Page not found/i)).toBeInTheDocument();
  });
});
