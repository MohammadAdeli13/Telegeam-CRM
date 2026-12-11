import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { searchMatches } from '@/shared/lib/fa-normalize';
import { cn } from '@/shared/lib/cn';
import { Check, ChevronDown, X } from '@/shared/ui/icons';
import { Label } from '@/shared/ui/label';

/** One row of the listbox. `value` is what the consumer stores; `hint` is its second line. */
export interface SearchableComboboxOption {
  readonly value: string;
  readonly label: string;
  readonly hint?: string;
}

export interface SearchableComboboxProps {
  /** DOM id of the input; also prefixes the listbox/option ids. */
  id: string;
  label: string;
  /** Shown when nothing is selected and the field is not being typed into. */
  placeholder: string;
  searchPlaceholder: string;
  /** Accessible name of the in-field "show all" chevron. */
  showAllLabel: string;
  clearLabel: string;
  noResultsLabel: string;
  options: readonly SearchableComboboxOption[];
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  loading?: boolean;
  invalid?: boolean;
  /** Helper line under the field (also used as the "province first" hint when disabled). */
  hint?: string;
  /** Error line under the field; wins over `hint`. */
  error?: string;
  /**
   * Called with the raw search text whenever it changes (and once on mount with `''`).
   * Server-paged sources (the product picker) use it to debounce a fetch; purely local
   * sources ignore it.
   */
  onSearchChange?: (query: string) => void;
}

/**
 * Row height and window sizing. Counties per province never exceed 37, but the
 * "all counties" list is 484 and a shop can have hundreds of products, so anything
 * past 200 rows is windowed: only ~40 rows are in the DOM around the scroll offset.
 */
const ROW_HEIGHT = 44;
const WINDOW_THRESHOLD = 200;
const WINDOW_SIZE = 40;
const OVERSCAN = 8;

/**
 * v0.3.5-a F1-3 — the single searchable picker behind the province, city, category and
 * product filters.
 *
 * Accessibility: the input is a real `combobox` (`aria-expanded`, `aria-controls`,
 * `aria-activedescendant`, `aria-autocomplete="list"`) and the popup is a `listbox` of
 * `option` rows, so screen readers announce the active row while focus stays in the
 * field. Up/Down/Home/End/Enter/Escape all work; Escape returns to the committed value.
 *
 * Mobile: the input is `readOnly` until the user taps it, and the "show all" chevron
 * opens the list without focusing an editable field, so opening the picker never raises
 * the on-screen keyboard (DESIGN_SPEC §6.7).
 */
export function SearchableCombobox({
  id,
  label,
  placeholder,
  searchPlaceholder,
  showAllLabel,
  clearLabel,
  noResultsLabel,
  options,
  value,
  onChange,
  disabled = false,
  loading = false,
  invalid = false,
  hint,
  error,
  onSearchChange,
}: SearchableComboboxProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const labelId = `${id}-label`;
  const listId = `${id}-listbox`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [scrollTop, setScrollTop] = useState(0);

  const selected = useMemo(
    () => options.find((option) => option.value === value) ?? null,
    [options, value],
  );

  const filtered = useMemo(() => {
    if (!query.trim()) {
      return options;
    }
    return options.filter((option) =>
      searchMatches(option.hint ? [option.label, option.hint] : [option.label], query),
    );
  }, [options, query]);

  const windowed = filtered.length > WINDOW_THRESHOLD;

  const { start, end } = useMemo(() => {
    if (!windowed) {
      return { start: 0, end: filtered.length };
    }
    const firstVisible = Math.floor(scrollTop / ROW_HEIGHT);
    const windowStart = Math.max(
      0,
      Math.min(firstVisible - OVERSCAN, filtered.length - WINDOW_SIZE),
    );
    return { start: windowStart, end: Math.min(filtered.length, windowStart + WINDOW_SIZE) };
  }, [filtered.length, scrollTop, windowed]);

  const reset = () => {
    setOpen(false);
    setEditing(false);
    setQuery('');
    setActiveIndex(-1);
    setScrollTop(0);
  };

  // A query change re-filters, so the previously active row no longer means anything.
  useEffect(() => {
    setActiveIndex(query ? 0 : -1);
    setScrollTop(0);
  }, [query]);

  // Server-paged consumers see the search text through this ref, so passing an inline
  // callback never re-runs (and re-fetches) on every render.
  const searchHandler = useRef(onSearchChange);
  useEffect(() => {
    searchHandler.current = onSearchChange;
  }, [onSearchChange]);
  useEffect(() => {
    searchHandler.current?.(query);
  }, [query]);

  // Outside pointer-down closes the popup (the bottom-sheet backdrop, another field, …).
  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const container = containerRef.current;
      if (container && event.target instanceof Node && container.contains(event.target)) {
        return;
      }
      setOpen(false);
      setEditing(false);
      setQuery('');
      setActiveIndex(-1);
      setScrollTop(0);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [open]);

  // Keep the active row inside the window when arrowing through a > 200 row list.
  useEffect(() => {
    if (!windowed || !open || activeIndex < 0) {
      return;
    }
    const list = listRef.current;
    if (!list) {
      return;
    }
    const rowTop = activeIndex * ROW_HEIGHT;
    const viewport = list.clientHeight || ROW_HEIGHT * 6;
    if (rowTop < list.scrollTop) {
      list.scrollTop = Math.max(0, rowTop - ROW_HEIGHT * 2);
      setScrollTop(list.scrollTop);
    } else if (rowTop + ROW_HEIGHT > list.scrollTop + viewport) {
      list.scrollTop = rowTop - viewport + ROW_HEIGHT * 2;
      setScrollTop(list.scrollTop);
    }
  }, [activeIndex, open, windowed]);

  const openList = () => {
    if (disabled) {
      return;
    }
    setOpen(true);
    setEditing(false);
    setQuery('');
    // Focus stays in the field for `aria-activedescendant` navigation, but the input
    // remains read-only so opening the list cannot raise the mobile keyboard.
    inputRef.current?.focus({ preventScroll: true });
  };

  const choose = (option: SearchableComboboxOption) => {
    onChange(option.value);
    reset();
    inputRef.current?.focus({ preventScroll: true });
  };

  const moveActive = (delta: number) => {
    if (filtered.length === 0) {
      return;
    }
    setActiveIndex((current) => {
      const base = current < 0 ? (delta > 0 ? 0 : filtered.length - 1) : current + delta;
      return Math.min(filtered.length - 1, Math.max(0, base));
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (!open) {
          setOpen(true);
        }
        moveActive(1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        if (!open) {
          setOpen(true);
        }
        moveActive(-1);
        return;
      case 'Home':
        if (open) {
          event.preventDefault();
          setActiveIndex(0);
        }
        return;
      case 'End':
        if (open) {
          event.preventDefault();
          setActiveIndex(filtered.length - 1);
        }
        return;
      case 'Enter': {
        if (!open) {
          return;
        }
        event.preventDefault();
        const option = filtered[activeIndex];
        if (option) {
          choose(option);
        }
        return;
      }
      case 'Escape':
        if (open) {
          // v0.3.5-a — the picker is the innermost consumer of Escape. The overlay
          // arbiter (`useOverlayBehaviour` O-6) listens on `window`, so without
          // `stopPropagation` the same keystroke would close the bottom sheet AND its
          // listbox. Escape here means "dismiss the popup", never "leave the sheet".
          event.preventDefault();
          event.stopPropagation();
          reset();
        }
        return;
      case 'Tab':
        if (open) {
          reset();
        }
        return;
      default:
        break;
    }

    // First keystroke in a read-only field (mobile keyboard is closed) starts the search
    // instead of being swallowed by the browser.
    if (!editing && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      setEditing(true);
      setOpen(true);
      setQuery(event.key);
      event.preventDefault();
    }
  };

  const describedBy =
    [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;

  return (
    <div>
      <Label id={labelId} htmlFor={id}>
        {label}
      </Label>

      <div ref={containerRef} className="relative">
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          readOnly={!editing}
          disabled={disabled}
          value={editing ? query : (selected?.label ?? (value ?? ''))}
          placeholder={editing ? searchPlaceholder : placeholder}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && activeIndex >= 0 ? `${listId}-option-${activeIndex}` : undefined
          }
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          aria-labelledby={labelId}
          className={cn(
            'flex min-h-11 w-full rounded-control border border-input bg-background ps-3 pe-24 py-2 text-base text-foreground',
            'transition-colors duration-150 placeholder:text-muted-foreground motion-reduce:transition-none',
            'focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
            'aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50',
            'cursor-pointer read-only:cursor-pointer',
          )}
          onClick={() => {
            if (disabled) {
              return;
            }
            setEditing(true);
            setOpen(true);
          }}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && containerRef.current?.contains(next)) {
              return;
            }
            reset();
          }}
        />

        <div className="absolute inset-y-0 end-0 flex items-center pe-1">
          {value !== null && !disabled ? (
            <button
              type="button"
              aria-label={clearLabel}
              onClick={() => {
                onChange(null);
                reset();
                inputRef.current?.focus({ preventScroll: true });
              }}
              className="grid size-11 place-items-center rounded-control text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          ) : null}

          <button
            type="button"
            aria-label={showAllLabel}
            aria-expanded={open}
            disabled={disabled}
            onClick={() => {
              if (open) {
                reset();
                return;
              }
              openList();
            }}
            className="grid size-11 place-items-center rounded-control text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ChevronDown
              className={cn('size-4 transition-transform', open && 'rotate-180')}
              aria-hidden="true"
            />
          </button>
        </div>

        {open ? (
          <div
            ref={listRef}
            onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
            className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto overscroll-contain rounded-control border border-border bg-popover p-1 text-popover-foreground shadow-lg"
            aria-busy={loading || undefined}
          >
            {loading ? (
              <div role="status" aria-live="polite" className="space-y-1 p-1">
                {[0, 1, 2].map((row) => (
                  <div key={row} className="min-h-11 animate-pulse rounded-control bg-muted" />
                ))}
              </div>
            ) : (
              <>
                <ul
                  role="listbox"
                  id={listId}
                  aria-labelledby={labelId}
                  style={{
                    paddingTop: windowed ? start * ROW_HEIGHT : 0,
                    paddingBottom: windowed ? (filtered.length - end) * ROW_HEIGHT : 0,
                  }}
                >
                  {filtered.slice(start, end).map((option, offset) => {
                    const index = start + offset;
                    const isSelected = option.value === value;
                    const isActive = index === activeIndex;
                    return (
                      <li
                        key={option.value}
                        id={`${listId}-option-${index}`}
                        role="option"
                        aria-selected={isSelected}
                        style={{ minHeight: ROW_HEIGHT }}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => choose(option)}
                        className={cn(
                          'flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-control px-2 py-2',
                          isActive ? 'bg-muted text-foreground' : 'hover:bg-muted',
                        )}
                      >
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-base text-foreground">{option.label}</span>
                          {option.hint ? (
                            <span className="truncate text-caption text-muted-foreground">
                              {option.hint}
                            </span>
                          ) : null}
                        </span>
                        {isSelected ? (
                          <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {filtered.length === 0 ? (
                  <p role="status" className="px-3 py-3 text-base text-muted-foreground">
                    {noResultsLabel}
                  </p>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>

      {error ? (
        <p id={errorId} className="mt-1 text-caption text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="mt-1 text-caption text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
