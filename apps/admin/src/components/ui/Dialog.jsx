import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

// Tracks stacked dialogs so Escape, Tab trapping, and focusin containment
// act exclusively on the topmost open dialog (e.g. MediaPickerDialog over a form dialog).
const openDialogStack = [];

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true'
  );
}

export function Dialog({
  open,
  title,
  description = null,
  onClose,
  children,
  maxWidthClass = 'max-w-lg',
  zIndexClass = 'z-50',
  closeDisabled = false,
}) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef(null);
  const closeBtnRef = useRef(null);
  const previousFocusRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);

  useEffect(() => {
    onCloseRef.current = onClose;
    closeDisabledRef.current = closeDisabled;
  }, [onClose, closeDisabled]);

  useEffect(() => {
    if (!open) return undefined;

    const dialogToken = Symbol('dialog');
    openDialogStack.push(dialogToken);
    const isTopDialog = () =>
      openDialogStack[openDialogStack.length - 1] === dialogToken;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusFallback = () => {
      const panel = panelRef.current;
      const focusables = getFocusableElements(panel);
      // Prefer first form control inside dialog body, else close button, else panel
      const firstBodyInput = focusables.find(
        (el) =>
          el !== closeBtnRef.current &&
          ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)
      );
      if (firstBodyInput && firstBodyInput.isConnected) {
        firstBodyInput.focus();
      } else if (closeBtnRef.current && closeBtnRef.current.isConnected && !closeBtnRef.current.disabled) {
        closeBtnRef.current.focus();
      } else if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        panel?.focus();
      }
    };

    focusFallback();

    let redirecting = false;
    const handleFocusIn = (e) => {
      if (redirecting || !isTopDialog()) return;
      const panel = panelRef.current;
      if (!panel || !panel.isConnected) return;
      if (e.target instanceof Node && panel.contains(e.target)) return;
      redirecting = true;
      try {
        focusFallback();
      } finally {
        redirecting = false;
      }
    };

    const handleKeyDown = (e) => {
      if (!isTopDialog()) return;
      if (e.key === 'Escape') {
        if (!closeDisabledRef.current) {
          e.preventDefault();
          onCloseRef.current?.();
        }
        return;
      }
      if (e.key !== 'Tab') return;

      const panel = panelRef.current;
      const focusables = getFocusableElements(panel);
      if (focusables.length === 0) {
        e.preventDefault();
        panel?.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (!panel?.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('focusin', handleFocusIn);
      const idx = openDialogStack.indexOf(dialogToken);
      if (idx !== -1) openDialogStack.splice(idx, 1);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className={`fixed inset-0 ${zIndexClass} flex items-center justify-center p-4`}>
      <div
        className="fixed inset-0 bg-ink/50"
        aria-hidden="true"
        onClick={() => {
          if (!closeDisabled) onClose?.();
        }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={`relative z-10 flex max-h-[90vh] w-full ${maxWidthClass} flex-col rounded-lg border border-border bg-surface shadow-xl focus:outline-none`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="font-display text-2xl font-semibold text-ink">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="mt-1 text-xs text-ink-muted">
                {description}
              </p>
            ) : null}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            disabled={closeDisabled}
            onClick={() => {
              if (!closeDisabled) onClose?.();
            }}
            aria-label="Close dialog"
            className="rounded-md p-1.5 text-ink-muted transition-colors hover:bg-subtle hover:text-ink disabled:opacity-50"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
