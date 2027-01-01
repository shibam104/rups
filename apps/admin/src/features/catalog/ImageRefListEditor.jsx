import { useId, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Image as ImageIcon,
  Images,
  Plus,
  Star,
  Trash2,
} from 'lucide-react';
import { Button, Input } from '../../components/ui/index.js';
import { MediaPickerDialog } from '../media/MediaPickerDialog.jsx';
import { validateImageRef } from './catalogUtils.js';

/**
 * Manages unique Cloudinary image references for products and variants.
 * Supports picking existing managed assets via `MediaPickerDialog`, ordering,
 * primary-image selection, removal, and optional manual reference entry.
 */
export function ImageRefListEditor({
  images = [],
  onChange,
  maxItems = 15,
  label = 'Images',
  purpose = 'products',
}) {
  const urlId = useId();
  const publicId = useId();
  const altId = useId();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [pubId, setPubId] = useState('');
  const [alt, setAlt] = useState('');
  const [error, setError] = useState('');

  const normalizeOrder = (list) => {
    if (list.length === 0) return [];
    const hasPrimary = list.some((img) => img.isPrimary);
    return list.map((img, idx) => ({
      ...img,
      isPrimary: hasPrimary ? Boolean(img.isPrimary) : idx === 0,
      sortOrder: idx,
    }));
  };

  const handlePicked = (selectedAssets) => {
    const existingIds = new Set(images.map((img) => img.publicId));
    const additions = [];
    for (const asset of selectedAssets || []) {
      if (!asset?.publicId || !asset?.url) continue;
      if (existingIds.has(asset.publicId)) continue;
      if (images.length + additions.length >= maxItems) break;
      existingIds.add(asset.publicId);
      additions.push({
        url: asset.url,
        publicId: asset.publicId,
        isPrimary: false,
        sortOrder: images.length + additions.length,
      });
    }
    if (additions.length === 0) {
      setError('Selected images are already attached or the maximum limit has been reached.');
      return;
    }
    setError('');
    onChange(normalizeOrder([...images, ...additions]));
  };

  const handleAdd = () => {
    if (images.length >= maxItems) {
      setError(`Maximum of ${maxItems} images allowed.`);
      return;
    }
    if (!url.trim() && !pubId.trim()) {
      setError('Enter both an HTTPS Cloudinary image URL and publicId.');
      return;
    }
    const checked = validateImageRef(
      {
        url,
        publicId: pubId,
        alt,
        isPrimary: images.length === 0,
        sortOrder: images.length,
      },
      { requireCloudinaryUploadUrl: true }
    );
    if (checked.error) {
      setError(checked.error);
      return;
    }
    if (images.some((img) => img.publicId === checked.value.publicId)) {
      setError('This media asset is already attached.');
      return;
    }
    setError('');
    onChange(normalizeOrder([...images, checked.value]));
    setUrl('');
    setPubId('');
    setAlt('');
  };

  const handleRemove = (index) => {
    const next = images.filter((_, idx) => idx !== index);
    onChange(normalizeOrder(next));
  };

  const handleMove = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= images.length) return;
    const next = [...images];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    onChange(normalizeOrder(next));
  };

  const handleSetPrimary = (index) => {
    const next = images.map((img, idx) => ({
      ...img,
      isPrimary: idx === index,
      sortOrder: idx,
    }));
    onChange(next);
  };

  const remainingSlots = Math.max(0, maxItems - images.length);
  const existingPublicIds = images.map((img) => img.publicId);

  return (
    <div className="space-y-3 rounded-md border border-border bg-canvas/60 px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-ink">
            {label} ({images.length}/{maxItems})
          </p>
          <p className="text-[11px] text-ink-muted">
            Select managed <code>{purpose}</code> assets from the Media Library or manage order and
            primary image.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          disabled={remainingSlots === 0}
          onClick={() => setPickerOpen(true)}
        >
          <Images className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Browse Media Library</span>
        </Button>
      </div>

      {images.length > 0 ? (
        <ul className="space-y-2">
          {images.map((img, idx) => (
            <li
              key={img.publicId}
              className="flex flex-wrap items-center justify-between gap-3 rounded border border-border bg-surface px-2.5 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                {img.url ? (
                  <img
                    src={img.url}
                    alt={img.alt || img.publicId}
                    className="h-9 w-9 shrink-0 rounded border border-border object-cover"
                  />
                ) : (
                  <ImageIcon className="h-5 w-5 shrink-0 text-ink-muted" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <p className="truncate font-mono text-[11px] text-ink">{img.publicId}</p>
                  <div className="flex items-center gap-2 text-[10px] text-ink-muted">
                    <span>Order {idx + 1}</span>
                    {img.isPrimary ? (
                      <span className="font-medium uppercase tracking-wider text-accent">
                        Primary
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1">
                {!img.isPrimary ? (
                  <button
                    type="button"
                    onClick={() => handleSetPrimary(idx)}
                    aria-label={`Set ${img.publicId} as primary`}
                    title="Set as primary"
                    className="rounded p-1 text-ink-muted hover:bg-subtle hover:text-accent"
                  >
                    <Star className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => handleMove(idx, -1)}
                  aria-label={`Move ${img.publicId} up`}
                  title="Move up"
                  className="rounded p-1 text-ink-muted hover:bg-subtle disabled:opacity-40"
                >
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={idx === images.length - 1}
                  onClick={() => handleMove(idx, 1)}
                  aria-label={`Move ${img.publicId} down`}
                  title="Move down"
                  className="rounded p-1 text-ink-muted hover:bg-subtle disabled:opacity-40"
                >
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => handleRemove(idx)}
                  aria-label={`Remove image ${img.publicId}`}
                  className="rounded p-1 text-danger hover:bg-danger-soft"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <details className="rounded border border-border bg-surface/70 px-2.5 py-2">
        <summary className="cursor-pointer text-[11px] font-medium text-ink-muted hover:text-ink">
          Or enter managed Cloudinary reference manually
        </summary>
        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
          <Input
            id={urlId}
            label="Cloudinary URL"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://res.cloudinary.com/.../image/upload/..."
          />
          <Input
            id={publicId}
            label="publicId"
            value={pubId}
            onChange={(e) => setPubId(e.target.value)}
            placeholder="prod/products/..."
          />
          <Input
            id={altId}
            label="Alt text (optional)"
            value={alt}
            onChange={(e) => setAlt(e.target.value)}
            placeholder="Product view"
          />
        </div>
        <div className="mt-2.5">
          <Button type="button" variant="secondary" onClick={handleAdd}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add Image Reference</span>
          </Button>
        </div>
      </details>

      <MediaPickerDialog
        open={pickerOpen}
        purpose={purpose}
        multiple
        maxSelect={remainingSlots}
        existingPublicIds={existingPublicIds}
        title={`Select ${label}`}
        onSelect={handlePicked}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  );
}
