import { useEffect, useId, useRef, useState } from 'react';
import { Images } from 'lucide-react';
import { Button, Dialog, Input } from '../../components/ui/index.js';
import { MediaPickerDialog } from '../media/MediaPickerDialog.jsx';
import {
  SLUG_RE,
  formatCatalogError,
  slugify,
  validateImageRef,
} from './catalogUtils.js';

export function BrandFormDialog({
  open,
  mode = 'create',
  brand = null,
  onSubmit,
  onClose,
}) {
  const nameId = useId();
  const slugId = useId();
  const descId = useId();
  const activeId = useId();
  const logoUrlId = useId();
  const logoPublicId = useId();

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [logoUrl, setLogoUrl] = useState('');
  const [logoPublicIdVal, setLogoPublicIdVal] = useState('');
  const [removeLogo, setRemoveLogo] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && brand) {
      setName(brand.name || '');
      setSlug(brand.slug || '');
      setSlugEdited(true);
      setDescription(brand.description || '');
      setIsActive(Boolean(brand.isActive));
      setLogoUrl(brand.logo?.url || '');
      setLogoPublicIdVal(brand.logo?.publicId || '');
      setRemoveLogo(false);
    } else {
      setName('');
      setSlug('');
      setSlugEdited(false);
      setDescription('');
      setIsActive(true);
      setLogoUrl('');
      setLogoPublicIdVal('');
      setRemoveLogo(false);
    }
    setFieldErrors({});
    setSubmitError('');
    setSubmitting(false);
    setPickerOpen(false);
    submittingRef.current = false;
  }, [open, mode, brand]);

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

    if (cleanName.length < 2 || cleanName.length > 80) {
      errors.name = 'Brand name must be between 2 and 80 characters.';
    }
    if (!SLUG_RE.test(cleanSlug) || cleanSlug.length < 2 || cleanSlug.length > 100) {
      errors.slug = 'Slug must be lowercase kebab-case (2–100 chars).';
    }
    if (description.trim().length > 500) {
      errors.description = 'Description cannot exceed 500 characters.';
    }

    let nextLogo;
    if (removeLogo) {
      nextLogo = null;
    } else if (logoUrl.trim() || logoPublicIdVal.trim()) {
      const checked = validateImageRef({ url: logoUrl, publicId: logoPublicIdVal });
      if (checked.error) {
        errors.logo = checked.error;
      } else {
        nextLogo = checked.value;
      }
    } else if (mode === 'edit' && brand?.logo) {
      nextLogo = null;
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    const payload = {
      name: cleanName,
      slug: cleanSlug,
      description: description.trim() ? description.trim() : null,
      isActive,
    };

    if (nextLogo !== undefined) {
      if (mode === 'edit') {
        const same =
          brand?.logo?.url === nextLogo?.url && brand?.logo?.publicId === nextLogo?.publicId;
        if (!same) {
          payload.logo = nextLogo;
        }
      } else if (nextLogo !== null) {
        payload.logo = nextLogo;
      }
    }

    setFieldErrors({});
    setSubmitError('');
    setSubmitting(true);
    submittingRef.current = true;
    try {
      await onSubmit(payload);
    } catch (err) {
      setSubmitError(formatCatalogError(err, 'Could not save brand.'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={mode === 'edit' ? 'Edit Brand' : 'Create Brand'}
      description="Brand names and slugs are unique across the catalog."
      onClose={onClose}
      closeDisabled={submitting}
      maxWidthClass="max-w-lg"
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
            label="Brand Name"
            value={name}
            onChange={(e) => handleNameChange(e.target.value)}
            placeholder="e.g. Aura Cosmetics"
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
            placeholder="e.g. aura-cosmetics"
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
            placeholder="Brief brand overview"
          />
          {fieldErrors.description ? (
            <p className="mt-1 text-xs text-danger">{fieldErrors.description}</p>
          ) : null}
        </div>

        <label htmlFor={activeId} className="flex items-center gap-2.5 text-sm text-ink">
          <input
            id={activeId}
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
            className="h-4 w-4 rounded border-border text-accent focus:ring-accent"
          />
          <span>Active</span>
        </label>

        <div className="space-y-3 rounded-md border border-border bg-canvas/60 px-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-ink">Brand Logo (optional)</p>
              <p className="text-[11px] text-ink-muted">
                Choose a managed <code>brands</code> asset from the Media Library.
              </p>
            </div>
            <Button type="button" variant="secondary" onClick={() => setPickerOpen(true)}>
              <Images className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{logoUrl && !removeLogo ? 'Replace Logo' : 'Browse Media Library'}</span>
            </Button>
          </div>

          {logoUrl && logoPublicIdVal && !removeLogo ? (
            <div className="flex items-center justify-between gap-3 rounded border border-border bg-surface px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-3">
                <img
                  src={logoUrl}
                  alt={name || brand?.name || 'Selected brand logo'}
                  className="h-12 w-12 shrink-0 rounded border border-border bg-surface object-contain"
                />
                <p className="truncate font-mono text-[11px] text-ink">{logoPublicIdVal}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRemoveLogo(true);
                  setLogoUrl('');
                  setLogoPublicIdVal('');
                }}
                className="shrink-0 text-xs font-medium text-danger underline underline-offset-2"
              >
                Remove logo
              </button>
            </div>
          ) : null}

          <details className="rounded border border-border bg-surface/70 px-2.5 py-2">
            <summary className="cursor-pointer text-[11px] font-medium text-ink-muted hover:text-ink">
              Or enter managed Cloudinary reference manually
            </summary>
            <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
              <Input
                id={logoUrlId}
                label="Logo URL (HTTPS)"
                value={logoUrl}
                onChange={(e) => {
                  setRemoveLogo(false);
                  setLogoUrl(e.target.value);
                }}
                placeholder="https://res.cloudinary.com/..."
              />
              <Input
                id={logoPublicId}
                label="Cloudinary publicId"
                value={logoPublicIdVal}
                onChange={(e) => {
                  setRemoveLogo(false);
                  setLogoPublicIdVal(e.target.value);
                }}
                placeholder="prod/brands/..."
              />
            </div>
          </details>

          {fieldErrors.logo ? (
            <p className="text-xs text-danger">{fieldErrors.logo}</p>
          ) : null}
        </div>

        <MediaPickerDialog
          open={pickerOpen}
          purpose="brands"
          multiple={false}
          existingPublicIds={logoPublicIdVal && !removeLogo ? [logoPublicIdVal] : []}
          title="Select Brand Logo"
          onSelect={(asset) => {
            setRemoveLogo(false);
            setLogoUrl(asset.url);
            setLogoPublicIdVal(asset.publicId);
            setFieldErrors((prev) => ({ ...prev, logo: undefined }));
          }}
          onClose={() => setPickerOpen(false)}
        />

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Saving...' : mode === 'edit' ? 'Save Changes' : 'Create Brand'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
