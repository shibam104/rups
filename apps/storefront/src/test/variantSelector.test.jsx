import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { VariantSelector } from '../features/products/VariantSelector.jsx';

const SAMPLE_PRODUCT = {
  name: 'Velvet Matte Lipstick',
  hasVariants: true,
  optionNames: ['Shade', 'Size'],
  defaultVariantId: 'v1',
  variants: [
    {
      id: 'v1',
      sku: 'LPK-RUBY-4G',
      label: 'Ruby / 4g',
      optionValues: { Shade: 'Ruby', Size: '4g' },
      swatchHex: '#A11D33',
      pricePaise: 59900,
      mrpPaise: 79900,
      images: [],
      availableQuantity: 5,
      inStock: true,
    },
    {
      id: 'v2',
      sku: 'LPK-NUDE-4G',
      label: 'Nude / 4g',
      optionValues: { Shade: 'Nude', Size: '4g' },
      swatchHex: '#C2957A',
      pricePaise: 64900,
      mrpPaise: null,
      images: [],
      availableQuantity: 0,
      inStock: false,
    },
    {
      id: 'v3',
      sku: 'LPK-PLUM-8G',
      label: 'Plum / 8g',
      optionValues: { Shade: 'Plum', Size: '8g' },
      swatchHex: '#5E274A',
      pricePaise: 89900,
      mrpPaise: 99900,
      images: [],
      availableQuantity: 2,
      inStock: true,
    },
  ],
};

function Harness({ product = SAMPLE_PRODUCT }) {
  const [selected, setSelected] = useState(product.variants[0]);
  return (
    <VariantSelector
      product={product}
      selectedVariant={selected}
      onSelectVariant={setSelected}
    />
  );
}

describe('VariantSelector (Milestone 4B)', () => {
  it('displays price, MRP, swatch availability, disables out-of-stock options, and updates price on selection', () => {
    render(<Harness />);

    expect(screen.getByText(/599\.00/)).toBeInTheDocument();
    expect(screen.getByText(/799\.00/)).toBeInTheDocument();
    expect(screen.getByText(/5 available for pickup/i)).toBeInTheDocument();

    // Unavailable shade ("Nude") has zero in-stock variants -> disabled
    const nudeBtn = screen.getByRole('button', { name: /Nude/i });
    expect(nudeBtn).toBeDisabled();

    // Selecting "Plum" switches to available Plum / 8g variant and updates price & stock
    const plumBtn = screen.getByRole('button', { name: /Plum/i });
    fireEvent.click(plumBtn);
    expect(screen.getByText(/899\.00/)).toBeInTheDocument();
    expect(screen.getByText(/999\.00/)).toBeInTheDocument();
    expect(screen.getByText(/2 available for pickup/i)).toBeInTheDocument();
    expect(screen.getByText(/Selected: Plum \/ 8g/i)).toBeInTheDocument();
  });

  it('shows unavailable notice when variants array is empty', () => {
    render(
      <VariantSelector
        product={{ hasVariants: false, optionNames: [], variants: [] }}
        selectedVariant={null}
        onSelectVariant={() => {}}
      />
    );
    expect(screen.getByText(/currently unavailable/i)).toBeInTheDocument();
  });
});
