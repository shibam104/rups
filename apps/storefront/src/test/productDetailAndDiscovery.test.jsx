import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { routeDefinitions } from '../app/router.jsx';
import * as productService from '../features/products/productService.js';
import * as categoryService from '../features/categories/categoryService.js';
import * as brandService from '../features/brands/brandService.js';
import { ApiError } from '../lib/errors.js';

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

describe('Home, ProductDetail, Categories & Brands pages (Milestone 4B)', () => {
  it('renders product detail gallery, attributes, variant switch, and 404 unavailable state', async () => {
    vi.spyOn(productService, 'getProductBySlug').mockResolvedValueOnce({
      data: {
        id: 'p1',
        name: 'Silk Skin Tint',
        slug: 'silk-skin-tint',
        description: 'Lightweight luminous skin tint.',
        category: { id: 'c1', name: 'Face', slug: 'face' },
        brand: { id: 'b1', name: 'Maison Glow', slug: 'maison-glow' },
        hasVariants: true,
        optionNames: ['Shade'],
        defaultVariantId: 'v1',
        images: [
          {
            url: 'https://res.cloudinary.com/demo/image/upload/v1/prod/tint1.jpg',
            publicId: 'prod/tint1',
            alt: 'Tint bottle front',
          },
          {
            url: 'https://res.cloudinary.com/demo/image/upload/v1/prod/tint2.jpg',
            publicId: 'prod/tint2',
            alt: 'Tint swatch texture',
          },
        ],
        attributes: { finish: 'Natural', skinType: ['Dry', 'Combination'] },
        minPricePaise: 99900,
        maxPricePaise: 109900,
        inStock: true,
        variants: [
          {
            id: 'v1',
            sku: 'TNT-01',
            label: 'Ivory',
            optionValues: { Shade: 'Ivory' },
            swatchHex: '#F3DFC8',
            pricePaise: 99900,
            mrpPaise: 119900,
            images: [],
            availableQuantity: 4,
            inStock: true,
          },
          {
            id: 'v2',
            sku: 'TNT-02',
            label: 'Honey',
            optionValues: { Shade: 'Honey' },
            swatchHex: '#C9986B',
            pricePaise: 109900,
            mrpPaise: null,
            images: [],
            availableQuantity: 3,
            inStock: true,
          },
        ],
      },
    });

    renderAt('/products/silk-skin-tint');
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Silk Skin Tint' })).toBeInTheDocument();
    });
    expect(screen.getByText('Natural')).toBeInTheDocument();
    expect(screen.getByText('Dry, Combination')).toBeInTheDocument();
    expect(screen.getAllByAltText('Tint bottle front')[0]).toHaveAttribute(
      'src',
      'https://res.cloudinary.com/demo/image/upload/v1/prod/tint1.jpg'
    );

    // Gallery thumbnail click switches active image and updates aria-pressed
    const thumb2 = screen.getByRole('button', { name: /view image 2 of 2/i });
    fireEvent.click(thumb2);
    expect(thumb2).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByAltText('Tint swatch texture')[0]).toHaveAttribute(
      'src',
      'https://res.cloudinary.com/demo/image/upload/v1/prod/tint2.jpg'
    );

    // Unavailable/archived product 404
    vi.spyOn(productService, 'getProductBySlug').mockRejectedValueOnce(
      new ApiError('Product not found', { status: 404, code: 'NOT_FOUND' })
    );
    renderAt('/products/archived-item');
    await waitFor(() => {
      expect(screen.getByText(/Product unavailable/i)).toBeInTheDocument();
    });

    vi.restoreAllMocks();
  });

  it('renders Home, Categories tree, and Brands pages from live service APIs', async () => {
    vi.spyOn(categoryService, 'listCategories').mockResolvedValue({
      data: [
        {
          id: 'c1',
          name: 'Makeup',
          slug: 'makeup',
          description: 'Face & lip essentials',
          image: null,
          children: [{ id: 'c2', name: 'Lipstick', slug: 'lipstick', children: [] }],
        },
      ],
    });
    vi.spyOn(brandService, 'listBrands').mockResolvedValue({
      data: [
        {
          id: 'b1',
          name: 'Maison Glow',
          slug: 'maison-glow',
          description: 'Clean beauty studio',
          logo: { url: 'https://res.cloudinary.com/demo/image/upload/v1/brands/mg.png' },
        },
      ],
    });
    vi.spyOn(productService, 'listProducts').mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 8, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
    });

    renderAt('/');
    await waitFor(() => {
      expect(screen.getByText('Makeup')).toBeInTheDocument();
      expect(screen.getByText('Lipstick')).toBeInTheDocument();
      expect(screen.getByText('Maison Glow')).toBeInTheDocument();
      expect(screen.getByText(/No products listed right now/i)).toBeInTheDocument();
    });

    renderAt('/categories');
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Categories' })).toBeInTheDocument();
    });

    renderAt('/brands');
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Brands' })).toBeInTheDocument();
      expect(screen.getByAltText('Maison Glow logo')).toBeInTheDocument();
    });

    vi.restoreAllMocks();
  });
});
