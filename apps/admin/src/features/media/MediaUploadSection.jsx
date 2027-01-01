import { useId, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button, Card } from '../../components/ui/index.js';
import { formatCatalogError } from '../catalog/catalogUtils.js';
import {
  MEDIA_PURPOSES,
  formatBytes,
  validateMediaFileClient,
} from './mediaConstants.js';
import { uploadMedia } from './mediaService.js';

export function MediaUploadSection({ onUploaded }) {
  const purposeId = useId();
  const fileInputId = useId();
  const fileInputRef = useRef(null);
  const submittingRef = useRef(false);

  const [purpose, setPurpose] = useState('products');
  const [selectedFile, setSelectedFile] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);

  const selectFile = (file) => {
    const validationError = validateMediaFileClient(file);
    if (validationError) {
      setSelectedFile(null);
      setError(validationError);
      return;
    }
    setError('');
    setSelectedFile(file);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0] || null;
    if (file) selectFile(file);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    if (!MEDIA_PURPOSES.includes(purpose)) {
      setError('Select a valid media purpose (products, categories, or brands).');
      return;
    }
    const validationError = validateMediaFileClient(selectedFile);
    if (validationError) {
      setError(validationError);
      return;
    }

    submittingRef.current = true;
    setUploading(true);
    setError('');
    try {
      const res = await uploadMedia(selectedFile, purpose);
      const uploaded = res.data;
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      onUploaded?.({
        ...uploaded,
        purpose,
        originalName: selectedFile.name,
        uploadedAt: new Date().toISOString(),
        status: 'AVAILABLE',
      });
    } catch (err) {
      setError(formatCatalogError(err, 'Image upload failed.'));
    } finally {
      submittingRef.current = false;
      setUploading(false);
    }
  };

  return (
    <Card>
      <div className="border-b border-border pb-4">
        <h2 className="font-display text-2xl font-semibold text-ink">Upload Image</h2>
        <p className="mt-1 text-xs text-ink-muted">
          Uploads pass through the backend&apos;s Multer + magic-byte + Sharp validation before
          reaching Cloudinary. JPEG, PNG, and WebP only (SVG rejected), max 5 MB, 6000 px, 25 MP.
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-4">
        <div className="max-w-xs">
          <label htmlFor={purposeId} className="mb-1.5 block text-sm font-medium text-ink">
            Purpose
          </label>
          <select
            id={purposeId}
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            disabled={uploading}
            className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          >
            {MEDIA_PURPOSES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors ${
            dragging ? 'border-accent bg-accent-soft/40' : 'border-border bg-canvas/50'
          }`}
        >
          <Upload className="h-7 w-7 text-ink-muted" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-ink">
            Drop a JPEG, PNG, or WebP image here, or choose a file
          </p>
          <label
            htmlFor={fileInputId}
            className="mt-3 cursor-pointer rounded-md border border-border bg-surface px-3.5 py-1.5 text-xs font-medium text-ink hover:bg-subtle"
          >
            Select Image File
          </label>
          <input
            ref={fileInputRef}
            id={fileInputId}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={uploading}
            onChange={(e) => {
              const file = e.target.files?.[0] || null;
              if (file) selectFile(file);
            }}
            className="sr-only"
          />
          {selectedFile ? (
            <p className="mt-3 text-xs text-ink">
              Selected: <strong>{selectedFile.name}</strong> ({formatBytes(selectedFile.size)})
            </p>
          ) : null}
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs text-danger"
          >
            {error}
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button type="submit" disabled={uploading}>
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>{uploading ? 'Uploading...' : 'Upload Image'}</span>
          </Button>
        </div>
      </form>
    </Card>
  );
}
