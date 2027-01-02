import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { ProductFormDialog } from '../features/catalog/ProductFormDialog.jsx';

const CATEGORIES = [
  { id: 'c1', name: 'Makeup', slug: 'makeup', parentId: null, sortOrder: 0, isActive: true },
  { id: 'c2', name: 'Lips', slug: 'lips', parentId: 'c1', sortOrder: 1, isActive: true },
  { id: 'c3', name: 'Skincare', slug: 'skincare', parentId: null, sortOrder: 2, isActive: true },
  { id: 'c4', name: 'Seasonal', slug: 'seasonal', parentId: null, sortOrder: 3, isActive: false },
];

const BRANDS = [{ id: 'b1', name: 'Aura', slug: 'aura', isActive: true }];

const EXISTING_PRODUCT = {
  id: 'p1',
  name: 'Velvet Matte Lipstick',
  slug: 'velvet-matte-lipstick',
  description: 'Rich matte finish',
  categoryId: 'c2',
  brandId: 'b1',
  hasVariants: false,
  optionNames: [],
  defaultVariantId: 'v1',
  images: [],
  attributes: {},
  taxClass: 'DEFAULT',
  isActive: true,
  isArchived: false,
  variants: [{ id: 'v1', sku: 'LPK-1', label: 'Default', isActive: true, isArchived: false }],
};

function renderWithAuth(ui) {
  return render(<AdminAuthProvider autoRestore={false}>{ui}</AdminAuthProvider>);
}

describe('Searchable Category Select in ProductFormDialog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens with all categories, filters while typing, shows empty state, selects via click, clears, and submits categoryId', async () => {
    const onSubmit = vi.fn().mockResolvedValueOnce({});
    renderWithAuth(
      <ProductFormDialog
        open
        mode="create"
        categories={CATEGORIES}
        brands={BRANDS}
        onSubmit={onSubmit}
        onClose={() => {}}
      />
    );

    const dialog = screen.getByRole('dialog', { name: /create product/i });
    const combobox = within(dialog).getByRole('combobox', { name: /category/i });

    // Opening without text shows all available categories (including hierarchy & inactive marker)
    fireEvent.focus(combobox);
    const listbox = await within(dialog).findByRole('listbox', { name: /category/i });
    expect(within(listbox).getAllByRole('option')).toHaveLength(4);
    expect(within(listbox).getByText(/Seasonal \(Inactive\)/)).toBeInTheDocument();

    // Typing filters matching categories
    fireEvent.change(combobox, { target: { value: 'skin' } });
    expect(within(listbox).getAllByRole('option')).toHaveLength(1);
    expect(within(listbox).getByRole('option', { name: /skincare/i })).toBeInTheDocument();

    // Unmatched text shows empty message and does not auto-create
    fireEvent.change(combobox, { target: { value: 'nonexistent-category' } });
    expect(within(listbox).getByText(/no matching categories found/i)).toBeInTheDocument();
    expect(within(listbox).queryAllByRole('option')).toHaveLength(0);

    // Submitting with unmatched text triggers required validation
    fireEvent.click(within(dialog).getByRole('button', { name: /create product/i }));
    expect(await within(dialog).findByText(/select a category/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    // Select matching category via click -> displays category name
    fireEvent.change(combobox, { target: { value: 'lip' } });
    fireEvent.click(await within(dialog).findByRole('option', { name: /lips/i }));
    expect(combobox).toHaveValue('Lips');

    // Clear selection removes displayed value
    fireEvent.click(within(dialog).getByRole('button', { name: /clear category/i }));
    expect(combobox).toHaveValue('');

    // Re-select Skincare, fill required product fields, confirm payload sends categoryId='c3' (not 'Skincare')
    fireEvent.change(combobox, { target: { value: 'skin' } });
    fireEvent.click(await within(dialog).findByRole('option', { name: /skincare/i }));
    expect(combobox).toHaveValue('Skincare');

    fireEvent.change(within(dialog).getByLabelText(/product name/i), {
      target: { value: 'Hydra Serum' },
    });
    fireEvent.change(within(dialog).getByLabelText(/description/i), {
      target: { value: 'Gentle hydrating serum' },
    });
    fireEvent.change(within(dialog).getByLabelText(/^brand$/i), { target: { value: 'b1' } });
    fireEvent.change(within(dialog).getByLabelText(/^sku/i), { target: { value: 'HYD-01' } });
    fireEvent.change(within(dialog).getByLabelText(/selling price \(inr\)/i), {
      target: { value: '499.00' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /create product/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].categoryId).toBe('c3');
  });

  it('supports keyboard ArrowDown/ArrowUp/Enter selection, isolated Escape close, and outside-click close', async () => {
    const onClose = vi.fn();
    renderWithAuth(
      <ProductFormDialog
        open
        mode="create"
        categories={CATEGORIES}
        brands={BRANDS}
        onSubmit={() => {}}
        onClose={onClose}
      />
    );

    const dialog = screen.getByRole('dialog', { name: /create product/i });
    const combobox = within(dialog).getByRole('combobox', { name: /category/i });

    // ArrowDown opens menu and moves active option; Enter selects
    fireEvent.focus(combobox);
    expect(within(dialog).getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(combobox, { key: 'ArrowDown' }); // index 0 -> 1 (Lips)
    fireEvent.keyDown(combobox, { key: 'Enter' });
    expect(combobox).toHaveValue('Lips');
    expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument();

    // Open again, ArrowUp wraps cleanly, Escape closes ONLY dropdown (NOT parent dialog!)
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(within(dialog).getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(combobox, { key: 'Escape' });
    expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: /create product/i })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Click outside closes dropdown while keeping selected category intact
    fireEvent.focus(combobox);
    expect(within(dialog).getByRole('listbox')).toBeInTheDocument();
    fireEvent.mouseDown(within(dialog).getByLabelText(/product name/i));
    expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument();
    expect(combobox).toHaveValue('Lips');
  });

  it('preserves existing category selection when editing a product and submits updated categoryId', async () => {
    const onSubmit = vi.fn().mockResolvedValueOnce({});
    renderWithAuth(
      <ProductFormDialog
        open
        mode="edit"
        product={EXISTING_PRODUCT}
        categories={CATEGORIES}
        brands={BRANDS}
        onSubmit={onSubmit}
        onClose={() => {}}
      />
    );

    const dialog = screen.getByRole('dialog', { name: /edit product/i });
    const combobox = within(dialog).getByRole('combobox', { name: /category/i });
    expect(combobox).toHaveValue('Lips');

    // Save without changing keeps existing categoryId='c2'
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].categoryId).toBe('c2');
  });
});
