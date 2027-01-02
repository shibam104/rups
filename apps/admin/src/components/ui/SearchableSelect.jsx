import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';

/**
 * Accessible, zero-dependency searchable combobox matching Admin form styling.
 *
 * - Typing filters existing options only; never creates new values automatically.
 * - Submits the selected option's `value` (never the typed display text).
 * - Supports click, ArrowUp/ArrowDown, Enter, Escape (isolated from parent Dialog),
 *   outside-click close, and a clear button.
 */
export function SearchableSelect({
  id,
  label,
  options = [],
  value = '',
  onChange,
  placeholder = 'Search or select...',
  emptyMessage = 'No matching options found.',
  error = '',
  required = false,
  disabled = false,
  clearLabel = 'Clear selection',
  className = '',
}) {
  const generatedId = useId();
  const inputId = id || generatedId;
  const listboxId = `${inputId}-listbox`;
  const errorId = `${inputId}-error`;

  const containerRef = useRef(null);
  const inputRef = useRef(null);
  const optionRefs = useRef([]);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [isFiltering, setIsFiltering] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const filteredOptions = useMemo(() => {
    if (!isFiltering) return options;
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((opt) => {
      const haystack = String(opt.searchText || opt.label || '').toLowerCase();
      return haystack.includes(needle);
    });
  }, [options, query, isFiltering]);

  const closeDropdown = () => {
    setOpen(false);
    setIsFiltering(false);
    setQuery('');
    setActiveIndex(-1);
  };

  // Close when clicking outside the combobox container
  useEffect(() => {
    if (!open) return undefined;
    const handleOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        closeDropdown();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  // Keep highlighted option scrolled into view during keyboard navigation
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = optionRefs.current[activeIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  const selectOption = (opt) => {
    if (!opt || opt.disabled) return;
    onChange?.(opt.value);
    closeDropdown();
  };

  const handleClear = () => {
    onChange?.('');
    setQuery('');
    setIsFiltering(false);
    setActiveIndex(-1);
    setOpen(true);
    inputRef.current?.focus();
  };

  const openMenu = () => {
    if (disabled) return;
    if (!open) {
      setOpen(true);
      setIsFiltering(false);
      setQuery('');
      const selectedIdx = options.findIndex((opt) => opt.value === value);
      setActiveIndex(selectedIdx >= 0 ? selectedIdx : options.length > 0 ? 0 : -1);
    }
  };

  const handleInputChange = (e) => {
    const nextText = e.target.value;
    setQuery(nextText);
    setIsFiltering(true);
    setOpen(true);
    setActiveIndex(0);
    // Clear selected value as soon as the user edits text so a stale ID cannot be submitted silently
    if (value) {
      onChange?.('');
    }
  };

  const handleKeyDown = (e) => {
    if (disabled) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      if (filteredOptions.length === 0) {
        setActiveIndex(-1);
        return;
      }
      setActiveIndex((prev) => (prev + 1) % filteredOptions.length);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      if (filteredOptions.length === 0) {
        setActiveIndex(-1);
        return;
      }
      setActiveIndex((prev) => (prev <= 0 ? filteredOptions.length - 1 : prev - 1));
      return;
    }

    if (e.key === 'Enter' && open) {
      e.preventDefault();
      if (activeIndex >= 0 && activeIndex < filteredOptions.length) {
        selectOption(filteredOptions[activeIndex]);
      }
      return;
    }

    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopImmediatePropagation?.();
      closeDropdown();
    }
  };

  const displayedInputValue = isFiltering ? query : selectedOption ? selectedOption.label : '';
  const showClear = !disabled && (Boolean(value) || Boolean(query));
  const activeOptionId =
    open && activeIndex >= 0 && activeIndex < filteredOptions.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      {label ? (
        <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium text-ink">
          {label}
          {required ? (
            <span className="ml-0.5 text-danger" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}

      <div className="relative">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          aria-required={required ? 'true' : undefined}
          disabled={disabled}
          value={displayedInputValue}
          placeholder={placeholder}
          onFocus={openMenu}
          onClick={openMenu}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          className={`block w-full rounded-md border bg-surface py-2 pl-3 pr-14 text-sm text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-70 ${
            error ? 'border-danger focus:border-danger focus:ring-danger' : 'border-border'
          }`}
        />

        <div className="absolute inset-y-0 right-0 flex items-center gap-0.5 pr-1.5">
          {showClear ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClear}
              aria-label={clearLabel}
              className="rounded p-1 text-ink-muted transition-colors hover:bg-subtle hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (open) closeDropdown();
              else {
                openMenu();
                inputRef.current?.focus();
              }
            }}
            aria-label={open ? `Close ${label || 'options'}` : `Open ${label || 'options'}`}
            className="rounded p-1 text-ink-muted transition-colors hover:text-ink disabled:opacity-50"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>
        </div>

        {open ? (
          <ul
            id={listboxId}
            role="listbox"
            aria-label={label || 'Options'}
            className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-lg"
          >
            {filteredOptions.length === 0 ? (
              <li
                role="presentation"
                className="px-3 py-2 text-xs text-ink-muted"
              >
                {emptyMessage}
              </li>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isActive = idx === activeIndex;
                return (
                  <li
                    key={opt.value}
                    id={`${listboxId}-opt-${idx}`}
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={opt.disabled ? 'true' : undefined}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => selectOption(opt)}
                    className={`cursor-pointer px-3 py-2 text-sm transition-colors ${
                      opt.disabled
                        ? 'cursor-not-allowed text-ink-muted/60'
                        : isActive
                          ? 'bg-accent-soft text-accent'
                          : isSelected
                            ? 'bg-subtle font-medium text-ink'
                            : 'text-ink hover:bg-subtle'
                    }`}
                  >
                    <span className="block truncate">{opt.displayLabel || opt.label}</span>
                  </li>
                );
              })
            )}
          </ul>
        ) : null}
      </div>

      {error ? (
        <p id={errorId} role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
