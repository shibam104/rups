import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Dialog } from '../components/ui/Dialog.jsx';

function DialogHarness({ onCloseSpy, emptyBody = false }) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open Modal
      </button>
      <button type="button">Outside Button</button>
      <Dialog
        open={open}
        onClose={() => {
          onCloseSpy?.();
          setOpen(false);
        }}
        title="Accessible Dialog"
        description="Keyboard focus test"
      >
        {emptyBody ? null : (
          <div>
            <input type="text" aria-label="First field" />
            <button type="button">Confirm Action</button>
          </div>
        )}
      </Dialog>
    </div>
  );
}

describe('Dialog keyboard accessibility (Milestone 4A.1)', () => {
  it('moves initial focus inside the dialog, traps Tab/Shift+Tab, closes on Escape, restores focus, and cleans up listener', () => {
    const onCloseSpy = vi.fn();
    const removeSpy = vi.spyOn(document, 'removeEventListener');

    render(<DialogHarness onCloseSpy={onCloseSpy} />);

    const trigger = screen.getByRole('button', { name: 'Open Modal' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);

    // Initial focus moves to first focusable element inside the dialog (close button)
    const closeBtn = screen.getByRole('button', { name: 'Close dialog' });
    const confirmBtn = screen.getByRole('button', { name: 'Confirm Action' });
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab on first focusable element wraps to last element inside dialog
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirmBtn);

    // Tab on last focusable element wraps back to first element inside dialog
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: false });
    expect(document.activeElement).toBe(closeBtn);

    // If focus somehow moved outside, Tab brings it back inside the dialog
    const outside = screen.getByRole('button', { name: 'Outside Button' });
    outside.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: false });
    expect(document.activeElement).toBe(closeBtn);

    // Escape closes dialog and restores focus to trigger
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);

    // Event listener cleaned up on close
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));

    // Pressing Escape again after close does NOT invoke onClose again
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCloseSpy).toHaveBeenCalledTimes(1);

    removeSpy.mockRestore();
  });

  it('cleans up keydown listener if unmounted while open', () => {
    const onCloseSpy = vi.fn();
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const { unmount } = render(
      <Dialog open onClose={onCloseSpy} title="Unmount Dialog">
        <button type="button">Inside</button>
      </Dialog>
    );

    unmount();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCloseSpy).not.toHaveBeenCalled();

    removeSpy.mockRestore();
  });
});
