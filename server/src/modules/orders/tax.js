/**
 * Computes integer-paise tax breakdown strictly from server store_settings.
 * Never trusts client-provided tax amounts or rates.
 */
export function calculateTax(subtotalPaise, settings) {
  const mode = settings?.taxMode || 'NONE';
  const label = settings?.taxLabel || 'Tax';
  const rateBps = Number.isInteger(settings?.defaultTaxRateBps) ? settings.defaultTaxRateBps : 0;

  if (mode === 'NONE' || rateBps === 0) {
    return {
      subtotalPaise,
      taxPaise: 0,
      totalPaise: subtotalPaise,
      taxSnapshot: {
        mode: 'NONE',
        label,
        rateBps: 0,
        taxablePaise: subtotalPaise,
        taxPaise: 0,
      },
    };
  }

  if (mode === 'INCLUSIVE') {
    const taxablePaise = Math.round((subtotalPaise * 10000) / (10000 + rateBps));
    const taxPaise = subtotalPaise - taxablePaise;
    return {
      subtotalPaise,
      taxPaise,
      totalPaise: subtotalPaise,
      taxSnapshot: {
        mode: 'INCLUSIVE',
        label,
        rateBps,
        taxablePaise,
        taxPaise,
      },
    };
  }

  // EXCLUSIVE
  const taxPaise = Math.round((subtotalPaise * rateBps) / 10000);
  const totalPaise = subtotalPaise + taxPaise;
  return {
    subtotalPaise,
    taxPaise,
    totalPaise,
    taxSnapshot: {
      mode: 'EXCLUSIVE',
      label,
      rateBps,
      taxablePaise: subtotalPaise,
      taxPaise,
    },
  };
}
