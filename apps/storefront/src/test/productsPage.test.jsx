import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { routeDefinitions } from '../app/router.jsx';
import * as productService from '../features/products/productService.js';
import * as categoryService from '../features/categories/categoryService.js';
import * as brandService from '../features/brands/brandService.js';

function renderProducts(initialEntry = '/products') {
  const router = createMemoryRouter(routeDefinitions, { initialEntries: [initialEntry] });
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

const makeProduct = (slug, name, minPaise, maxPaise = minPaise) => ({
  id: `id-${slug}`,
  name,
  slug,
  description: `${name} desc`,
  category: { id: 'c1', name: 'Lips', slug: 'lips' },
  brand: { id: 'b1', name: 'Atelier', slug: 'atelier' },
  hasVariants: maxPaise > minPaise,
  optionNames: [],
  images: [],
  minPricePaise: minPaise,
  maxPricePaise: maxPaise,
  inStock: true,
  variants: [],
});

describe('ProductsPage discovery, filters, pagination & stale-response safety (Milestone 4B)', () => {
  it('debounces search, converts INR to paise, resets page on filter change, and handles pagination', async () => {
    vi.spyOn(categoryService, 'listCategories').mockResolvedValue({
      data: [{ id: 'c1', name: 'Lips', slug: 'lips', children: [] }],
    });
    vi.spyOn(brandService, 'listBrands').mockResolvedValue({
      data: [{ id: 'b1', name: 'Atelier', slug: 'atelier' }],
    });
    const listSpy = vi.spyOn(productService, 'listProducts').mockResolvedValue({
      data: [makeProduct('velvet-lip', 'Velvet Lip', 49900, 69900)],
      pagination: { page: 2, limit: 12, total: 24, totalPages: 2, hasNext: false, hasPrev: true },
    });

    renderProducts('/products?page=2');

    await waitFor(() => {
      expect(screen.getByText('Velvet Lip')).toBeInTheDocument();
    });
    expect(screen.getByText(/499\.00.*699\.00/)).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }), expect.any(AbortSignal));

    // Selecting category resets page to 1
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'lips' } });
    await waitFor(() => {
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'lips', page: 1 }),
        expect.any(AbortSignal)
      );
    });

    // Apply price in rupees -> sent as integer paise
    fireEvent.change(screen.getByLabelText('Min (₹)'), { target: { value: '199.50' } });
    fireEvent.change(screen.getByLabelText('Max (₹)'), { target: { value: '899' } });
    fireEvent.click(screen.getByRole('button', { name: /apply price/i }));
    await waitFor(() => {
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ minPrice: 19950, maxPrice: 89900, page: 1 }),
        expect.any(AbortSignal)
      );
    });

    // Toggle in-stock & sort
    fireEvent.click(screen.getByLabelText(/in stock only/i));
    await waitFor(() => {
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ inStock: true, page: 1 }),
        expect.any(AbortSignal)
      );
    });

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'price_desc' } });
    await waitFor(() => {
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'price_desc', page: 1 }),
        expect.any(AbortSignal)
      );
    });

    // Search debounce sends single request after 300ms
    const beforeCalls = listSpy.mock.calls.length;
    const searchInput = screen.getByLabelText('Search');
    fireEvent.change(searchInput, { target: { value: 's' } });
    fireEvent.change(searchInput, { target: { value: 'se' } });
    fireEvent.change(searchInput, { target: { value: 'serum' } });
    expect(listSpy.mock.calls.length).toBe(beforeCalls);

    await act(async () => {
      await new Promise((r) => setTimeout(r, 360));
    });
    await waitFor(() => {
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'serum', page: 1 }),
        expect.any(AbortSignal)
      );
    });

    vi.restoreAllMocks();
  });

  it('prevents stale slow responses from overwriting newer filter results and renders error/empty states', async () => {
    vi.spyOn(categoryService, 'listCategories').mockResolvedValue({ data: [] });
    vi.spyOn(brandService, 'listBrands').mockResolvedValue({
      data: [{ id: 'b1', name: 'Atelier', slug: 'atelier' }],
    });

    let resolveSlow;
    const slowPromise = new Promise((resolve) => {
      resolveSlow = resolve;
    });

    vi.spyOn(productService, 'listProducts').mockImplementation(async (params) => {
      if (!params.brand) {
        return slowPromise;
      }
      return {
        data: [makeProduct('newer-item', 'Newer Filtered Item', 39900)],
        pagination: { page: 1, limit: 12, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      };
    });

    renderProducts('/products');

    // Change filter immediately before initial slow request finishes
    await waitFor(() => {
      expect(screen.getByLabelText('Brand')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText('Brand'), { target: { value: 'atelier' } });

    await waitFor(() => {
      expect(screen.getByText('Newer Filtered Item')).toBeInTheDocument();
    });

    // Now resolve the stale first request — UI MUST keep "Newer Filtered Item"
    await act(async () => {
      resolveSlow({
        data: [makeProduct('stale-item', 'Stale Old Item', 19900)],
        pagination: { page: 1, limit: 12, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      });
    });

    expect(screen.getByText('Newer Filtered Item')).toBeInTheDocument();
    expect(screen.queryByText('Stale Old Item')).not.toBeInTheDocument();

    // Error state with retry
    vi.spyOn(productService, 'listProducts').mockRejectedValueOnce(new Error('API offline'));
    fireEvent.click(screen.getByLabelText(/in stock only/i));
    await waitFor(() => {
      expect(screen.getByText(/Could not load products/i)).toBeInTheDocument();
    });

    // Retry yields empty state
    vi.spyOn(productService, 'listProducts').mockResolvedValueOnce({
      data: [],
      pagination: { page: 1, limit: 12, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
    });
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => {
      expect(screen.getByText(/No matching products found/i)).toBeInTheDocument();
    });

    vi.restoreAllMocks();
  });
});
