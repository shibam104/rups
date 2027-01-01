import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';

export function ProductGallery({ images = [], productName = 'Product' }) {
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    setSelectedIndex(0);
  }, [images]);

  if (!Array.isArray(images) || images.length === 0) {
    return (
      <div className="flex aspect-[4/5] w-full flex-col items-center justify-center gap-3 rounded-lg border border-border bg-subtle text-ink-muted/60">
        <Sparkles className="h-12 w-12" aria-hidden="true" />
        <span className="text-sm">Product image unavailable</span>
      </div>
    );
  }

  const safeIndex = selectedIndex < images.length ? selectedIndex : 0;
  const active = images[safeIndex];

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-lg border border-border bg-subtle">
        <img
          src={active.url}
          alt={active.alt || productName}
          className="aspect-[4/5] w-full object-cover"
        />
      </div>

      {images.length > 1 ? (
        <div
          className="grid grid-cols-5 gap-2.5 sm:grid-cols-6"
          role="group"
          aria-label="Product images"
        >
          {images.map((img, idx) => (
            <button
              key={img.publicId || img.url || idx}
              type="button"
              onClick={() => setSelectedIndex(idx)}
              aria-label={`View image ${idx + 1} of ${images.length}`}
              aria-pressed={idx === safeIndex}
              className={`overflow-hidden rounded-md border-2 bg-subtle transition-colors ${
                idx === safeIndex ? 'border-accent' : 'border-transparent hover:border-border'
              }`}
            >
              <img
                src={img.url}
                alt={img.alt || `${productName} thumbnail ${idx + 1}`}
                className="aspect-square w-full object-cover"
              />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
