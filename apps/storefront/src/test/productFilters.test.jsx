import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ProductFilters } from '../features/products/ProductFilters.jsx';

function FiltersHarness({ onPriceChange = vi.fn() }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [inStock, setInStock] = useState(false);

  return (
    <ProductFilters
      searchValue={search}
      onSearchChange={setSearch}
      category={category}
      onCategoryChange={setCategory}
      brand={brand}
      onBrandChange={setBrand}
      minPriceRupees={minPrice}
      maxPriceRupees={maxPrice}
      onPriceChange={(min, max) => {
        setMinPrice(min);
        setMaxPrice(max);
        onPriceChange(min, max);
      }}
      inStock={inStock}
      onInStockChange={setInStock}
      onClearAll={() => {
        setSearch('');
        setCategory('');
        setBrand('');
        setMinPrice('');
        setMaxPrice('');
        setInStock(false);
      }}
      categories={[
        { slug: 'lips', name: 'Lips', children: [{ slug: 'matte-lip', name: 'Matte', children: [] }] },
      ]}
      brands={[{ slug: 'atelier', name: 'Atelier' }]}
      hasActiveFilters={Boolean(search || category || brand || minPrice || maxPrice || inStock)}
    />
  );
}

describe('ProductFilters accessibility & sync (Milestone 4B.1)', () => {
  it('assigns unique IDs across mobile and desktop panels, links every label, and keeps both panels synchronized', () => {
    const onPriceChange = vi.fn();
    const { container } = render(<FiltersHarness onPriceChange={onPriceChange} />);

    // Open mobile filter panel so both mobile and desktop trees are mounted
    fireEvent.click(screen.getByRole('button', { name: /filters/i }));

    // 1. Zero duplicate IDs anywhere in the rendered DOM
    const idElements = Array.from(container.querySelectorAll('[id]'));
    const ids = idElements.map((el) => el.getAttribute('id'));
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);

    // 2. Every label's htmlFor points to an existing control inside container
    const labels = Array.from(container.querySelectorAll('label[for]'));
    expect(labels.length).toBeGreaterThanOrEqual(12); // 6 fields x 2 panels
    for (const label of labels) {
      const targetId = label.getAttribute('for');
      expect(container.querySelector(`#${CSS.escape(targetId)}`)).not.toBeNull();
    }

    // 3. Updating mobile controls synchronizes desktop controls immediately
    const searchInputs = screen.getAllByLabelText('Search');
    expect(searchInputs).toHaveLength(2);
    fireEvent.change(searchInputs[0], { target: { value: 'lipstick' } });
    expect(searchInputs[1]).toHaveValue('lipstick');

    const categorySelects = screen.getAllByLabelText('Category');
    fireEvent.change(categorySelects[0], { target: { value: 'matte-lip' } });
    expect(categorySelects[1]).toHaveValue('matte-lip');

    const brandSelects = screen.getAllByLabelText('Brand');
    fireEvent.change(brandSelects[0], { target: { value: 'atelier' } });
    expect(brandSelects[1]).toHaveValue('atelier');

    const minInputs = screen.getAllByLabelText('Min (₹)');
    const maxInputs = screen.getAllByLabelText('Max (₹)');
    fireEvent.change(minInputs[0], { target: { value: '200' } });
    fireEvent.change(maxInputs[0], { target: { value: '800' } });
    expect(minInputs[1]).toHaveValue('200');
    expect(maxInputs[1]).toHaveValue('800');

    const applyButtons = screen.getAllByRole('button', { name: /apply price/i });
    fireEvent.click(applyButtons[0]);
    expect(onPriceChange).toHaveBeenCalledWith('200', '800');

    const stockBoxes = screen.getAllByLabelText(/in stock only/i);
    fireEvent.click(stockBoxes[0]);
    expect(stockBoxes[1]).toBeChecked();

    // Validation still rejects invalid range
    fireEvent.change(minInputs[0], { target: { value: '900' } });
    fireEvent.change(maxInputs[0], { target: { value: '100' } });
    fireEvent.click(applyButtons[0]);
    expect(screen.getAllByText(/Minimum price cannot exceed maximum price/i).length).toBe(2);
  });
});
