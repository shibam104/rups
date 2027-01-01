import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Images } from 'lucide-react';
import { Button, Dialog, Input } from '../../components/ui/index.js';
import { MediaPickerDialog } from '../media/MediaPickerDialog.jsx';
import {
  SLUG_RE,
  buildCategoryHierarchy,
  formatCatalogError,
  slugify,
  validateImageRef,
} from './catalogUtils.js';

export function CategoryFormDialog({
  open,
  mode = 'create',
  category = null,
  allCategories = [],
  onSubmit,
  onClose,
}) {
  const nameId = useId();
  const slugId = useId();
  const descId = useId();
  const parentIdInput = useId();
  const sortOrderId = useId();
  const activeId = useId();
  const imgUrlId = useId();
  const imgPublicId = useId();

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [parentId, setParentId] = useState('');
  const [sortOrder, setSortOrder] = useState('0');
  const [isActive, setIsActive] = useState(true);
  const [imageUrl, setImageUrl] = useState('');
  const [imagePublicId, setImagePublicId] = useState('');
  const [removeImage, setRemoveImage] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && category) {
      setName(category.name || '');
      setSlug(category.slug || '');
      setSlugEdited(true);
      setDescription(category.description || '');
      setParentId(category.parentId || '');
      setSortOrder(String(category.sortOrder ?? 0));
      setIsActive(Boolean(category.isActive));
      setImageUrl(category.image?.url || '');
      setImagePublicId(category.image?.publicId || '');
      setRemoveImage(false);
    } else {
      setName('');
      setSlug('');
      setSlugEdited(false);
      setDescription('');
      setParentId('');
      setSortOrder('0');
      setIsActive(true);
      setImageUrl('');
      setImagePublicId('');
      setRemoveImage(false);
    }
    setFieldErrors({});
    setSubmitError('');
    setSubmitting(false);
    setPickerOpen(false);
    submittingRef.current = false;
  }, [open, mode, category]);

  const { ordered: parentOptions, blockedIds } = useMemo(() => {
    const { ordered, descendantsById } = buildCategoryHierarchy(allCategories);
    const blocked = new Set();
    if (mode === 'edit' && category?.id) {
      blocked.add(category.id);
      for (const d of descendantsById.get(category.id) || []) {
        blocked.add(d);
      }
    }
    return { ordered, blockedIds: blocked };
  }, [allCategories, mode, category]);

  const handleNameChange = (value) => {
    setName(value);
    if (!slugEdited && mode === 'create') {
      setSlug(slugify(value));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const errors = {};
    const cleanName = name.trim();
    const cleanSlug = slug.trim().toLowerCase();
    const parsedSort = Number(sortOrder);

    if (cleanName.length < 2 || cleanName.length > 80) {
      errors.name = 'Name must be between 2 and 80 characters.';
    }
    if (!SLUG_RE.test(cleanSlug) || cleanSlug.length < 2 || cleanSlug.length > 100) {
      errors.slug = 'Slug must be lowercase kebab-case (2–100 chars).';
    }
    if (description.trim().length > 500) {
      errors.description = 'Description cannot exceed 500 characters.';
    }
    if (
      sortOrder.trim() === '' ||
      !Number.isInteger(parsedSort) ||
      parsedSort < -10000 ||
      parsedSort > 10000
    ) {
      errors.sortOrder = 'Sort order must be an integer between -10,000 and 10,000.';
    }
    if (parentId && blockedIds.has(parentId)) {
      errors.parentId = 'A category cannot be its own parent or descendant.';
    }

    let nextImage;
    if (removeImage) {
      nextImage = null;
    } else if (imageUrl.trim() || imagePublicId.trim()) {
      const checked = validateImageRef({ url: imageUrl, publicId: imagePublicId });
      if (checked.error) {
        errors.image = checked.error;
      } else {
        nextImage = checked.value;
      }
    } else if (mode === 'edit' && category?.image) {
      nextImage = null;
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    const payload = {
      name: cleanName,
      slug: cleanSlug,
      description: description.trim() ? description.trim() : null,
      parentId: parentId || null,
      sortOrder: parsedSort,
      isActive,
    };

    if (nextImage !== undefined) {
      if (mode === 'edit') {
        const hadSameImage =
          category?.image?.url === nextImage?.url &&
          category?.image?.publicId === nextImage?.publicId;
        if (!hadSameImage) {
          payload.image = nextImage;
        }
      } else if (nextImage !== null) {
        payload.image = nextImage;
      }
    }

    setFieldErrors({});
    setSubmitError('');
    setSubmitting(true);
    submittingRef.current = true;
    try {
      await onSubmit(payload);
    } catch (err) {
      setSubmitError(formatCatalogError(err, 'Could not save category.'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={mode === 'edit' ? 'Edit Category' : 'Create Category'}
      description="Nested categories follow the active-ancestor rule enforced by the backend."
      onClose={onClose}
      closeDisabled={submitting}
      maxWidthClass="max-w-xl"
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {submitError ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs text-danger"
          >
            {submitError}
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            id={nameId}
            label="Category Name"
            value={name}
            onChange={(e) => handleNameChange(e.target.value)}
            placeholder="e.g. Skincare"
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
            placeholder="e.g. skincare"
            error={fieldErrors.slug}
            required
          />
        </div>

        <div>
          <label htmlFor={descId} className="mb-1.5 block text-sm font-medium text-ink">
            Description (optional)
          </label>
          <textarea
            id={descId}
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            placeholder="Short storefront summary"
          />
          {fieldErrors.description ? (
            <p className="mt-1 text-xs text-danger">{fieldErrors.description}</p>
          ) : null}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={parentIdInput} className="mb-1.5 block text-sm font-medium text-ink">
              Parent Category
            </label>
            <select
              id={parentIdInput}
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">None (top-level category)</option>
              {parentOptions
                .filter((opt) => !blockedIds.has(opt.id))
                .map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {'\u2014 '.repeat(opt.depth)}
                    {opt.name}
                    {!opt.isActive ? ' (Inactive)' : ''}
                  </option>
                ))}
            </select>
            {fieldErrors.parentId ? (
              <p className="mt-1 text-xs text-danger">{fieldErrors.parentId}</p>
            ) : (
              <p className="mt-1 text-[11px] text-ink-muted">
                Self and descendant categories are hidden to prevent cycles.
              </p>
            )}
          </div>

          <Input
            id={sortOrderId}
            label="Sort Order"
            type="number"
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value)}
            error={fieldErrors.sortOrder}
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
          <span>Active (visible in storefront when ancestors are also active)</span>
        </label>

        <div className="space-y-3 rounded-md border border-border bg-canvas/60 px-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-ink">Category Image (optional)</p>
              <p className="text-[11px] text-ink-muted">
                Choose a managed <code>categories</code> asset from the Media Library.
              </p>
            </div>
            <Button type="button" variant="secondary" onClick={() => setPickerOpen(true)}>
              <Images className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{imageUrl && !removeImage ? 'Replace Image' : 'Browse Media Library'}</span>
            </Button>
          </div>

          {imageUrl && imagePublicId && !removeImage ? (
            <div className="flex items-center justify-between gap-3 rounded border border-border bg-surface px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-3">
                <img
                  src={imageUrl}
                  alt={name || category?.name || 'Selected category'}
                  className="h-12 w-12 shrink-0 rounded border border-border object-cover"
                />
                <p className="truncate font-mono text-[11px] text-ink">{imagePublicId}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRemoveImage(true);
                  setImageUrl('');
                  setImagePublicId('');
                }}
                className="shrink-0 text-xs font-medium text-danger underline underline-offset-2"
              >
                Remove image
              </button>
            </div>
          ) : null}

          <details className="rounded border border-border bg-surface/70 px-2.5 py-2">
            <summary className="cursor-pointer text-[11px] font-medium text-ink-muted hover:text-ink">
              Or enter managed Cloudinary reference manually
            </summary>
            <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
              <Input
                id={imgUrlId}
                label="Image URL (HTTPS)"
                value={imageUrl}
                onChange={(e) => {
                  setRemoveImage(false);
                  setImageUrl(e.target.value);
                }}
                placeholder="https://res.cloudinary.com/..."
              />
              <Input
                id={imgPublicId}
                label="Cloudinary publicId"
                value={imagePublicId}
                onChange={(e) => {
                  setRemoveImage(false);
                  setImagePublicId(e.target.value);
                }}
                placeholder="prod/categories/..."
              />
            </div>
          </details>

          {fieldErrors.image ? (
            <p className="text-xs text-danger">{fieldErrors.image}</p>
          ) : null}
        </div>

        <MediaPickerDialog
          open={pickerOpen}
          purpose="categories"
          multiple={false}
          existingPublicIds={imagePublicId && !removeImage ? [imagePublicId] : []}
          title="Select Category Image"
          onSelect={(asset) => {
            setRemoveImage(false);
            setImageUrl(asset.url);
            setImagePublicId(asset.publicId);
            setFieldErrors((prev) => ({ ...prev, image: undefined }));
          }}
          onClose={() => setPickerOpen(false)}
        />

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting
              ? 'Saving...'
              : mode === 'edit'
                ? 'Save Changes'
                : 'Create Category'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
