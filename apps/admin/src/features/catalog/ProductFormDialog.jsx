import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Dialog, Input } from '../../components/ui/index.js';
import {
  SKU_RE,
  SLUG_RE,
  buildCategoryHierarchy,
  buildOptionComboKey,
  formatCatalogError,
  rupeesToPaise,
  slugify,
  validateSwatchHex,
} from './catalogUtils.js';
import { ImageRefListEditor } from './ImageRefListEditor.jsx';

function makeEmptyVariantDraft(index = 0) {
  return {
    key: `v-${index}-${Math.random().toString(36).slice(2, 7)}`,
    sku: '',
    label: index === 0 ? 'Default' : '',
    optionValues: {},
    swatchHex: '',
    priceInr: '',
    mrpInr: '',
    lowStockThreshold: '5',
    isActive: true,
  };
}

export function ProductFormDialog({
  open,
  mode = 'create',
  product = null,
  categories = [],
  brands = [],
  onSubmit,
  onClose,
}) {
  const nameId = useId();
  const slugId = useId();
  const descId = useId();
  const categoryIdInput = useId();
  const brandIdInput = useId();
  const taxClassId = useId();
  const activeId = useId();
  const defaultVariantIdInput = useId();
  const optionNamesId = useId();

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [taxClass, setTaxClass] = useState('DEFAULT');
  const [isActive, setIsActive] = useState(true);
  const [defaultVariantId, setDefaultVariantId] = useState('');
  const [images, setImages] = useState([]);
  const [attrRows, setAttrRows] = useState([]);

  // Create-only variant configuration
  const [hasVariants, setHasVariants] = useState(false);
  const [optionNamesInput, setOptionNamesInput] = useState('');
  const [draftVariants, setDraftVariants] = useState([makeEmptyVariantDraft(0)]);
  const [defaultVariantSku, setDefaultVariantSku] = useState('');

  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && product) {
      setName(product.name || '');
      setSlug(product.slug || '');
      setSlugEdited(true);
      setDescription(product.description || '');
      setCategoryId(product.categoryId || '');
      setBrandId(product.brandId || '');
      setTaxClass(product.taxClass || 'DEFAULT');
      setIsActive(Boolean(product.isActive));
      setDefaultVariantId(product.defaultVariantId || '');
      setImages(Array.isArray(product.images) ? product.images : []);
      const attrs = Object.entries(product.attributes || {}).map(([k, v], i) => ({
        id: `a-${i}`,
        key: k,
        value: Array.isArray(v) ? v.join(', ') : String(v ?? ''),
      }));
      setAttrRows(attrs);
    } else {
      setName('');
      setSlug('');
      setSlugEdited(false);
      setDescription('');
      setCategoryId('');
      setBrandId('');
      setTaxClass('DEFAULT');
      setIsActive(true);
      setDefaultVariantId('');
      setImages([]);
      setAttrRows([]);
      setHasVariants(false);
      setOptionNamesInput('');
      setDraftVariants([makeEmptyVariantDraft(0)]);
      setDefaultVariantSku('');
    }
    setFieldErrors({});
    setSubmitError('');
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, mode, product]);

  const orderedCategories = useMemo(
    () => buildCategoryHierarchy(categories).ordered,
    [categories]
  );

  const parsedOptionNames = useMemo(() => {
    if (!hasVariants) return [];
    const seen = new Set();
    const list = [];
    for (const part of optionNamesInput.split(',')) {
      const clean = part.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      list.push(clean);
    }
    return list;
  }, [hasVariants, optionNamesInput]);

  const handleNameChange = (value) => {
    setName(value);
    if (!slugEdited && mode === 'create') {
      setSlug(slugify(value));
    }
  };

  const updateDraftVariant = (index, patch) => {
    setDraftVariants((prev) =>
      prev.map((row, idx) => (idx === index ? { ...row, ...patch } : row))
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const errors = {};
    const cleanName = name.trim();
    const cleanSlug = slug.trim().toLowerCase();
    const cleanDesc = description.trim();
    const cleanTax = taxClass.trim().toUpperCase();

    if (cleanName.length < 2 || cleanName.length > 160) {
      errors.name = 'Name must be between 2 and 160 characters.';
    }
    if (!SLUG_RE.test(cleanSlug) || cleanSlug.length < 2 || cleanSlug.length > 180) {
      errors.slug = 'Slug must be lowercase kebab-case (2–180 chars).';
    }
    if (cleanDesc.length < 2 || cleanDesc.length > 4000) {
      errors.description = 'Description must be between 2 and 4,000 characters.';
    }
    if (!categoryId) {
      errors.categoryId = 'Select a category.';
    }
    if (!brandId) {
      errors.brandId = 'Select a brand.';
    }
    if (!cleanTax || cleanTax.length > 40) {
      errors.taxClass = 'Tax class must be 1–40 characters.';
    }

    const attributes = {};
    for (const row of attrRows) {
      const k = row.key.trim();
      const v = row.value.trim();
      if (!k && !v) continue;
      if (!k) {
        errors.attributes = 'Every attribute row with a value must have a key.';
        break;
      }
      attributes[k] = v;
    }

    if (mode === 'edit') {
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
        return;
      }

      const payload = {
        name: cleanName,
        slug: cleanSlug,
        description: cleanDesc,
        categoryId,
        brandId,
        taxClass: cleanTax,
        isActive,
        images,
        attributes,
      };
      if (defaultVariantId) {
        payload.defaultVariantId = defaultVariantId;
      }

      setFieldErrors({});
      setSubmitError('');
      setSubmitting(true);
      submittingRef.current = true;
      try {
        await onSubmit(payload);
      } catch (err) {
        setSubmitError(formatCatalogError(err, 'Could not update product.'));
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    // Create mode: validate variant configuration & initial variants
    if (hasVariants) {
      if (parsedOptionNames.length === 0) {
        errors.optionNames = 'Provide at least one option name (e.g. Shade or Size).';
      } else if (parsedOptionNames.length > 5) {
        errors.optionNames = 'Maximum of 5 option names allowed.';
      }
    }

    const variantsToValidate = hasVariants ? draftVariants : [draftVariants[0]];
    const builtVariants = [];
    const seenSkus = new Set();
    const seenCombos = new Set();

    variantsToValidate.forEach((row, idx) => {
      const sku = row.sku.trim().toUpperCase();
      const label = row.label.trim();
      const priceCheck = rupeesToPaise(row.priceInr);
      const mrpCheck = rupeesToPaise(row.mrpInr, { required: false });
      const thresholdNum = Number(row.lowStockThreshold);
      const swatchCheck = validateSwatchHex(row.swatchHex);

      if (!SKU_RE.test(sku) || sku.length < 2 || sku.length > 64) {
        errors[`variant_${idx}_sku`] = 'Valid uppercase SKU required (e.g. LPK-RUBY-01).';
      } else if (seenSkus.has(sku)) {
        errors[`variant_${idx}_sku`] = 'Duplicate SKU within this product.';
      } else {
        seenSkus.add(sku);
      }

      if (!label || label.length > 120) {
        errors[`variant_${idx}_label`] = 'Label is required (max 120 chars).';
      }
      if (priceCheck.error) {
        errors[`variant_${idx}_price`] = priceCheck.error;
      }
      if (mrpCheck.error) {
        errors[`variant_${idx}_mrp`] = mrpCheck.error;
      } else if (
        priceCheck.paise !== null &&
        mrpCheck.paise !== null &&
        mrpCheck.paise < priceCheck.paise
      ) {
        errors[`variant_${idx}_mrp`] = 'MRP must be greater than or equal to selling price.';
      }
      if (
        row.lowStockThreshold.trim() === '' ||
        !Number.isInteger(thresholdNum) ||
        thresholdNum < 0 ||
        thresholdNum > 100000
      ) {
        errors[`variant_${idx}_threshold`] = 'Enter a whole number between 0 and 100,000.';
      }
      if (swatchCheck.error) {
        errors[`variant_${idx}_swatch`] = swatchCheck.error;
      }

      const optionValues = {};
      if (hasVariants && parsedOptionNames.length > 0) {
        for (const optName of parsedOptionNames) {
          const val = String(row.optionValues?.[optName] ?? '').trim();
          if (!val) {
            errors[`variant_${idx}_opt_${optName}`] = `Enter ${optName}.`;
          } else {
            optionValues[optName] = val;
          }
        }
        const comboKey = buildOptionComboKey(parsedOptionNames, optionValues);
        if (seenCombos.has(comboKey)) {
          errors[`variant_${idx}_label`] =
            'Duplicate option combination within this product.';
        } else {
          seenCombos.add(comboKey);
        }
      }

      builtVariants.push({
        sku,
        label,
        optionValues,
        swatchHex: swatchCheck.value,
        pricePaise: priceCheck.paise,
        mrpPaise: mrpCheck.paise,
        lowStockThreshold: thresholdNum,
        isActive: Boolean(row.isActive),
      });
    });

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    const payload = {
      name: cleanName,
      slug: cleanSlug,
      description: cleanDesc,
      categoryId,
      brandId,
      hasVariants,
      optionNames: hasVariants ? parsedOptionNames : [],
      images,
      attributes,
      taxClass: cleanTax,
      isActive,
      variants: builtVariants,
    };

    const selectedDefaultSku = defaultVariantSku.trim().toUpperCase();
    if (selectedDefaultSku && builtVariants.some((v) => v.sku === selectedDefaultSku)) {
      payload.defaultVariantSku = selectedDefaultSku;
    }

    setFieldErrors({});
    setSubmitError('');
    setSubmitting(true);
    submittingRef.current = true;
    try {
      await onSubmit(payload);
    } catch (err) {
      setSubmitError(formatCatalogError(err, 'Could not create product.'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const eligibleDefaultVariants = (product?.variants || []).filter(
    (v) => v.isActive && !v.isArchived
  );

  return (
    <Dialog
      open={open}
      title={mode === 'edit' ? 'Edit Product' : 'Create Product'}
      description={
        mode === 'edit'
          ? 'Manage parent product details. Stock and variant records are edited separately.'
          : 'Create a product and its initial sellable variant(s). Initial inventory stock starts at 0 and is managed via Inventory (Phase 5D).'
      }
      onClose={onClose}
      closeDisabled={submitting}
      maxWidthClass="max-w-3xl"
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        {submitError ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs text-danger"
          >
            {submitError}
          </div>
        ) : null}

        {/* Section 1: Basics & Taxonomy */}
        <section className="space-y-4">
          <h3 className="border-b border-border pb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
            1. Basics &amp; Taxonomy
          </h3>

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              id={nameId}
              label="Product Name"
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="e.g. Velvet Matte Lipstick"
              error={fieldErrors.name}
              required
            />
            <Input
              id={slugId}
              label="Slug"
              value={slug}
              onChange={(e) => {
                setSlugEdited(true);
                setSlug(e.target.value);
              }}
              placeholder="e.g. velvet-matte-lipstick"
              error={fieldErrors.slug}
              required
            />
          </div>

          <div>
            <label htmlFor={descId} className="mb-1.5 block text-sm font-medium text-ink">
              Description
            </label>
            <textarea
              id={descId}
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              placeholder="Product details, finish, skin type suitability..."
            />
            {fieldErrors.description ? (
              <p className="mt-1 text-xs text-danger">{fieldErrors.description}</p>
            ) : null}
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor={categoryIdInput} className="mb-1.5 block text-sm font-medium text-ink">
                Category
              </label>
              <select
                id={categoryIdInput}
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                <option value="">Select category...</option>
                {orderedCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {'\u2014 '.repeat(cat.depth)}
                    {cat.name}
                    {!cat.isActive ? ' (Inactive)' : ''}
                  </option>
                ))}
              </select>
              {fieldErrors.categoryId ? (
                <p className="mt-1 text-xs text-danger">{fieldErrors.categoryId}</p>
              ) : null}
            </div>

            <div>
              <label htmlFor={brandIdInput} className="mb-1.5 block text-sm font-medium text-ink">
                Brand
              </label>
              <select
                id={brandIdInput}
                value={brandId}
                onChange={(e) => setBrandId(e.target.value)}
                className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                <option value="">Select brand...</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {!b.isActive ? ' (Inactive)' : ''}
                  </option>
                ))}
              </select>
              {fieldErrors.brandId ? (
                <p className="mt-1 text-xs text-danger">{fieldErrors.brandId}</p>
              ) : null}
            </div>

            <Input
              id={taxClassId}
              label="Tax Class"
              value={taxClass}
              onChange={(e) => setTaxClass(e.target.value)}
              placeholder="DEFAULT"
              error={fieldErrors.taxClass}
            />
          </div>

          <label htmlFor={activeId} className="flex items-center gap-2.5 text-sm text-ink">
            <input
              id={activeId}
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="h-4 w-4 rounded border-border text-accent focus:ring-accent"
            />
            <span>Active (requires active category, brand, and at least one active variant)</span>
          </label>
        </section>

        {/* Section 2: Variant Configuration */}
        {mode === 'edit' ? (
          <section className="space-y-3">
            <h3 className="border-b border-border pb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
              2. Default Variant
            </h3>
            <p className="text-xs text-ink-muted">
              Variant mode ({product?.hasVariants ? 'Multi-variant' : 'Single-variant'}) and option
              names are locked after creation. Manage individual variants on the product detail
              page.
            </p>
            {eligibleDefaultVariants.length > 0 ? (
              <div className="max-w-sm">
                <label
                  htmlFor={defaultVariantIdInput}
                  className="mb-1.5 block text-sm font-medium text-ink"
                >
                  Default Variant
                </label>
                <select
                  id={defaultVariantIdInput}
                  value={defaultVariantId}
                  onChange={(e) => setDefaultVariantId(e.target.value)}
                  className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  {eligibleDefaultVariants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label} ({v.sku})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </section>
        ) : (
          <section className="space-y-4">
            <h3 className="border-b border-border pb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
              2. Variant Configuration &amp; Pricing (INR)
            </h3>

            <div className="flex flex-wrap items-center gap-4 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="hasVariants"
                  checked={!hasVariants}
                  onChange={() => {
                    setHasVariants(false);
                    setDraftVariants((prev) => [prev[0] || makeEmptyVariantDraft(0)]);
                  }}
                />
                <span>Single-variant product</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="hasVariants"
                  checked={hasVariants}
                  onChange={() => {
                    setHasVariants(true);
                    if (!optionNamesInput.trim()) setOptionNamesInput('Shade');
                  }}
                />
                <span>Multi-variant product (shades, sizes, packs)</span>
              </label>
            </div>

            {hasVariants ? (
              <Input
                id={optionNamesId}
                label="Option Names (comma-separated)"
                value={optionNamesInput}
                onChange={(e) => setOptionNamesInput(e.target.value)}
                placeholder="e.g. Shade, Size"
                error={fieldErrors.optionNames}
                required
              />
            ) : null}

            <div className="space-y-3">
              {(hasVariants ? draftVariants : [draftVariants[0]]).map((row, idx) => (
                <div
                  key={row.key}
                  className="space-y-3 rounded-md border border-border bg-canvas/50 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-ink">
                      Variant {idx + 1}
                    </p>
                    {hasVariants && draftVariants.length > 1 ? (
                      <button
                        type="button"
                        onClick={() =>
                          setDraftVariants((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="inline-flex items-center gap-1 text-xs text-danger hover:underline"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Remove</span>
                      </button>
                    ) : null}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <Input
                      id={`v-${row.key}-sku`}
                      label="SKU"
                      value={row.sku}
                      onChange={(e) => updateDraftVariant(idx, { sku: e.target.value })}
                      placeholder="e.g. LPK-RUBY-01"
                      error={fieldErrors[`variant_${idx}_sku`]}
                      required
                    />
                    <Input
                      id={`v-${row.key}-label`}
                      label="Display Label"
                      value={row.label}
                      onChange={(e) => updateDraftVariant(idx, { label: e.target.value })}
                      placeholder={hasVariants ? 'e.g. Ruby Red / 4g' : 'Default'}
                      error={fieldErrors[`variant_${idx}_label`]}
                      required
                    />
                  </div>

                  {hasVariants && parsedOptionNames.length > 0 ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {parsedOptionNames.map((optName) => (
                        <Input
                          key={optName}
                          id={`v-${row.key}-opt-${optName}`}
                          label={optName}
                          value={row.optionValues?.[optName] || ''}
                          onChange={(e) =>
                            updateDraftVariant(idx, {
                              optionValues: {
                                ...(row.optionValues || {}),
                                [optName]: e.target.value,
                              },
                            })
                          }
                          placeholder={`Value for ${optName}`}
                          error={fieldErrors[`variant_${idx}_opt_${optName}`]}
                          required
                        />
                      ))}
                    </div>
                  ) : null}

                  <div className="grid gap-3 sm:grid-cols-4">
                    <Input
                      id={`v-${row.key}-price`}
                      label="Selling Price (INR)"
                      type="text"
                      inputMode="decimal"
                      value={row.priceInr}
                      onChange={(e) => updateDraftVariant(idx, { priceInr: e.target.value })}
                      placeholder="599.00"
                      error={fieldErrors[`variant_${idx}_price`]}
                      required
                    />
                    <Input
                      id={`v-${row.key}-mrp`}
                      label="MRP (INR, optional)"
                      type="text"
                      inputMode="decimal"
                      value={row.mrpInr}
                      onChange={(e) => updateDraftVariant(idx, { mrpInr: e.target.value })}
                      placeholder="699.00"
                      error={fieldErrors[`variant_${idx}_mrp`]}
                    />
                    <Input
                      id={`v-${row.key}-threshold`}
                      label="Low-Stock Threshold"
                      type="number"
                      min="0"
                      value={row.lowStockThreshold}
                      onChange={(e) =>
                        updateDraftVariant(idx, { lowStockThreshold: e.target.value })
                      }
                      error={fieldErrors[`variant_${idx}_threshold`]}
                    />
                    <Input
                      id={`v-${row.key}-swatch`}
                      label="Swatch Hex"
                      value={row.swatchHex}
                      onChange={(e) => updateDraftVariant(idx, { swatchHex: e.target.value })}
                      placeholder="#9C4A52"
                      error={fieldErrors[`variant_${idx}_swatch`]}
                    />
                  </div>
                </div>
              ))}

              {hasVariants ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      setDraftVariants((prev) => [...prev, makeEmptyVariantDraft(prev.length)])
                    }
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>Add Another Variant</span>
                  </Button>

                  {draftVariants.length > 1 ? (
                    <div className="flex items-center gap-2 text-xs">
                      <label htmlFor="default-sku-select" className="text-ink-muted">
                        Default SKU:
                      </label>
                      <select
                        id="default-sku-select"
                        value={defaultVariantSku}
                        onChange={(e) => setDefaultVariantSku(e.target.value)}
                        className="rounded border border-border bg-surface px-2 py-1 text-xs text-ink"
                      >
                        <option value="">First active variant</option>
                        {draftVariants
                          .filter((v) => v.sku.trim())
                          .map((v) => (
                            <option key={v.key} value={v.sku.trim().toUpperCase()}>
                              {v.sku.trim().toUpperCase()}
                            </option>
                          ))}
                      </select>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </section>
        )}

        {/* Section 3: Attributes & Images */}
        <section className="space-y-4">
          <h3 className="border-b border-border pb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
            3. Attributes &amp; Images
          </h3>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-ink">Product Attributes (optional)</p>
              <button
                type="button"
                onClick={() =>
                  setAttrRows((prev) => [
                    ...prev,
                    { id: `attr-${Date.now()}-${prev.length}`, key: '', value: '' },
                  ])
                }
                className="text-xs font-medium text-accent hover:underline"
              >
                + Add attribute
              </button>
            </div>
            {attrRows.map((row, idx) => (
              <div key={row.id} className="flex items-start gap-2">
                <input
                  type="text"
                  aria-label={`Attribute key ${idx + 1}`}
                  value={row.key}
                  onChange={(e) =>
                    setAttrRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r))
                    )
                  }
                  placeholder="e.g. finish"
                  className="w-1/3 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-ink"
                />
                <input
                  type="text"
                  aria-label={`Attribute value ${idx + 1}`}
                  value={row.value}
                  onChange={(e) =>
                    setAttrRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r))
                    )
                  }
                  placeholder="e.g. Velvet matte"
                  className="flex-1 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-ink"
                />
                <button
                  type="button"
                  onClick={() => setAttrRows((prev) => prev.filter((_, i) => i !== idx))}
                  aria-label={`Remove attribute ${idx + 1}`}
                  className="rounded p-1.5 text-danger hover:bg-danger-soft"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ))}
            {fieldErrors.attributes ? (
              <p className="text-xs text-danger">{fieldErrors.attributes}</p>
            ) : null}
          </div>

          <ImageRefListEditor
            images={images}
            onChange={setImages}
            maxItems={15}
            label="Product Images"
            purpose="products"
          />
        </section>

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting
              ? 'Saving...'
              : mode === 'edit'
                ? 'Save Changes'
                : 'Create Product'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
