import { Check, ChevronDown } from '@/shared/ui/icons';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from './badge';
import { BottomSheet } from './bottom-sheet';
import { Button } from './button';

/**
 * Wave 9 §3.1/§3.2 — the one shared single-row filter toolbar.
 *
 * Storefront catalogue, merchant products and merchant orders all consume this
 * component instead of stacking chip rows: a sort menu, one «فیلترها» control
 * carrying the active-filter count, and (optionally) the result count as the
 * trailing node. The popover pair `--popover`/`--popover-foreground` is a real
 * consumer here, and the sheet composes the existing `BottomSheet` so overlay
 * mechanics (Escape, BackButton, focus trap, scroll lock) stay in one arbiter.
 */
export interface SortOption {
  value: string;
  label: string;
}

export interface SortMenuProps {
  options: ReadonlyArray<SortOption>;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

export function SortMenu({ options, value, onChange, className }: SortMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  const selected = options.find((option) => option.value === value) ?? options[0];

  const focusTrigger = () => {
    const trigger = wrapperRef.current?.querySelector('button');
    trigger?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    const handlePointer = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      // The open menu is the innermost consumer: consume the keystroke so an overlay
      // that hosts this toolbar (O-6 listens on `window`) does not close as well.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      focusTrigger();
    };
    document.addEventListener('pointerdown', handlePointer);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointer);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // Move focus into the menu so keyboard users land on the current option.
  // QA M4 — keyed on `open` only: producers pass a fresh `options` array every
  // render, and depending on its identity stole focus back to the active item on
  // each background refetch while the user was tabbing through the menu.
  useEffect(() => {
    if (!open) return;
    const index = Math.max(0, options.findIndex((option) => option.value === value));
    itemRefs.current[index]?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focus only when the menu opens
  }, [open]);

  const choose = (next: string) => {
    triggerHaptic('selection');
    onChange(next);
    setOpen(false);
    focusTrigger();
  };

  return (
    <div ref={wrapperRef} className={cn('relative shrink-0', className)}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('filters.sort')}
        onClick={() => setOpen((current) => !current)}
        className="min-h-11 shrink-0"
      >
        <span className="max-w-32 truncate">{selected?.label ?? t('filters.sort')}</span>
        <ChevronDown
          // Closed = pointing down in every direction; only `open` flips it.
          // (The old `rtl:rotate-180` made Persian show an upward chevron.)
          className={cn('size-4 shrink-0', open && 'rotate-180')}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </Button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={t('filters.sort')}
          className="absolute start-0 top-full z-30 mt-1 min-w-48 max-w-[calc(100vw-2rem)] rounded-control border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {options.map((option, index) => {
            const active = option.value === value;
            return (
              <button
                key={option.value}
                ref={(node) => {
                  itemRefs.current[index] = node;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => choose(option.value)}
                className={cn(
                  'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control px-3 text-start text-body',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                  active ? 'bg-muted font-semibold text-foreground' : 'text-foreground hover:bg-muted',
                )}
              >
                <span>{option.label}</span>
                {active ? <Check className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export interface FilterToolbarProps {
  sortOptions: ReadonlyArray<SortOption>;
  sortValue: string;
  onSortChange: (value: string) => void;
  activeCount: number;
  onOpenFilters: () => void;
  trailing?: ReactNode;
  /**
   * v0.5.0 item 6 — an optional control that belongs *on* the toolbar row rather
   * than in a row of its own (the orders page's «انتخاب گروهی»). Purely additive:
   * consumers that pass nothing render exactly as before.
   */
  leading?: ReactNode;
}

export function FilterToolbar({
  sortOptions,
  sortValue,
  onSortChange,
  activeCount,
  onOpenFilters,
  trailing,
  leading,
}: FilterToolbarProps) {
  const { t, i18n } = useTranslation();

  return (
    // `flex-wrap` so a narrow 360 px bar wraps under control instead of overflowing;
    // with only the sort + filter pair nothing ever wraps.
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {leading}
      {/* QA L2 — one option means no choice; the endpoint has no sort key, so the
          trigger is omitted instead of opening a menu that cannot change anything. */}
      {sortOptions.length > 1 ? (
        <SortMenu options={sortOptions} value={sortValue} onChange={onSortChange} />
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onOpenFilters}
        className="min-h-11 shrink-0"
      >
        <span>{t('filters.button')}</span>
        {activeCount > 0 ? (
          <>
            <Badge
              variant="default"
              className="min-w-5 justify-center px-1.5 py-0 tabular-nums"
              aria-hidden="true"
            >
              {formatNumber(activeCount, i18n.language)}
            </Badge>
            <span className="sr-only">
              {t('filters.activeCount', { count: formatNumber(activeCount, i18n.language) })}
            </span>
          </>
        ) : null}
      </Button>
      {trailing ? (
        <div className="ms-auto min-w-0 text-caption text-muted-foreground">{trailing}</div>
      ) : null}
    </div>
  );
}

export interface FilterSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  onClear: () => void;
  onApply: () => void;
  /** Optional: a page may keep its apply CTA disabled while required fields are empty. */
  applyDisabled?: boolean;
}

export function FilterSheet({
  open,
  onClose,
  title,
  children,
  onClear,
  onApply,
  applyDisabled = false,
}: FilterSheetProps) {
  const { t } = useTranslation();

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" className="min-h-11 flex-1" onClick={onClear}>
            {t('filters.clear')}
          </Button>
          <Button
            type="button"
            variant="default"
            className="min-h-11 flex-1"
            onClick={onApply}
            disabled={applyDisabled}
          >
            {t('filters.apply')}
          </Button>
        </div>
      }
    >
      {children}
    </BottomSheet>
  );
}
