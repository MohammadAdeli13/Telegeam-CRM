import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { Button } from '@/shared/ui/button';
import { MoreHorizontal } from '@/shared/ui/icons';

/**
 * §8 — the drafts page's overflow menu.
 *
 * «پایان نشست» is a session-lifecycle control (ADR-0020 Q4), not a page action: it
 * used to sit next to the `<h1>` as a plain ghost button, where a stray tap ends the
 * channel session for every open draft. It now lives behind «⋯» and still asks for
 * confirmation through the page's `ConfirmDialog`.
 *
 * Mechanics mirror `SortMenu` (`shared/ui/filter-toolbar`): `role="menu"`, focus
 * moves to the first item, Escape closes and returns focus to the trigger, and a
 * pointerdown outside closes. The open menu consumes its own Escape so the page's
 * overlays cannot close as a side effect.
 */
export function DraftsOverflowMenu({
  items,
  className,
}: {
  items: ReadonlyArray<{ label: string; onSelect: () => void; destructive?: boolean }>;
  className?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  const triggerId = useId();

  const focusTrigger = useCallback(() => {
    document.getElementById(triggerId)?.focus({ preventScroll: true });
  }, [triggerId]);

  useEffect(() => {
    if (!open) return;
    const handlePointer = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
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
  }, [open, focusTrigger]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[0]?.focus({ preventScroll: true });
  }, [open]);

  return (
    <div ref={wrapperRef} className={cn('relative shrink-0', className)} data-testid="drafts-overflow-menu">
      <Button
        id={triggerId}
        type="button"
        variant="ghost"
        size="icon"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('merchantB.drafts.moreActions')}
        onClick={() => setOpen((current) => !current)}
      >
        <MoreHorizontal className="size-5" strokeWidth={1.75} aria-hidden="true" />
      </Button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={t('merchantB.drafts.moreActions')}
          className="absolute end-0 top-full z-30 mt-1 min-w-48 max-w-[calc(100vw-2rem)] rounded-control border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {items.map((item, index) => (
            <button
              key={item.label}
              ref={(node) => {
                itemRefs.current[index] = node;
              }}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className={cn(
                'flex min-h-11 w-full cursor-pointer items-center rounded-control px-3 text-start text-body',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                item.destructive
                  ? 'text-destructive-soft-foreground hover:bg-destructive-soft'
                  : 'text-foreground hover:bg-muted',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
