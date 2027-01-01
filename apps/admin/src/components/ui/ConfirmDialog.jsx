import { Button } from './Button.jsx';
import { Dialog } from './Dialog.jsx';

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmVariant = 'primary',
  loading = false,
  error = '',
  onConfirm,
  onClose,
}) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      closeDisabled={loading}
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-muted">{message}</p>
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs text-danger"
          >
            {error}
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={confirmVariant}
            onClick={onConfirm}
            disabled={loading}
          >
            {loading ? 'Processing...' : confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
