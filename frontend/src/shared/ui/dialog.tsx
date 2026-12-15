import { X } from '@/shared/ui/icons';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { Button } from './button';
import { useOverlayBehaviour } from './overlay-behaviour';
import { useSheetDrag } from './use-sheet-drag';

export function ModalDialog({
  open,
  title,
  description,
  onClose,
  children,
  className,
  stickyHeader = false,
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  /**
   * Opt-in (§8, channel-draft review): the sheet panel is the scroll container, so a
   * long body would carry the title and × off-screen. With this flag the title row
   * sticks to the panel's top edge — explicitly opted into, never the default, because
   * most dialogs are short and should keep their natural flow.
   */
  stickyHeader?: boolean;
}) {
  const { t } = useTranslation();
  // ADR-0004 §3.4 — scroll lock, Escape, BackButton and focus handling come from the
  // single overlay arbiter; this component adds no keydown/scroll-lock/BackButton code.
  // Focus lands on the dialog container (`tabIndex={-1}`), never on the first input:
  // no field may raise the on-screen keyboard just because the popup opened.
  const { containerRef } = useOverlayBehaviour({ open, onClose });
  // W8-10b — the sheet shape dismisses on a downward swipe from `scrollTop <= 0`.
  const drag = useSheetDrag({ open, onClose });

  if (!open) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-xs sm:items-center sm:p-4" /* design-tokens-allow: modal scrim needs 55% black over any page; DESIGN_SPEC §2 defines no scrim token and §2 is frozen */
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        {...drag}
        className={cn(
          'max-h-[90dvh] w-full touch-pan-y overflow-y-auto overscroll-contain rounded-t-card border border-border bg-card p-4 pt-[max(1rem,var(--app-safe-top))] pb-[max(1.5rem,var(--app-safe-bottom))] text-foreground shadow-xl sm:max-w-lg sm:rounded-card sm:p-5 sm:pt-[max(1.25rem,var(--app-safe-top))] sm:pb-[max(1.25rem,var(--app-safe-bottom))]',
          // P0-3 — a focused field scrolled into view must clear the in-dialog sticky
          // form footer instead of landing behind it; the footer itself is the last
          // flow child, so at max scroll it never overlays a field.
          'scroll-pb-24',
          className,
        )}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-border sm:hidden" aria-hidden="true" />
        {/* W8-10a — the title sits in its own 44 px centred row, exactly as tall as the
            × button's box, so their centre lines coincide even when a description sits
            below; no vertical padding on either side shifts the icon. */}
        <div
          data-sticky-header={stickyHeader ? 'true' : undefined}
          className={cn(
            'mb-4 flex items-start justify-between gap-3 border-b border-border pb-3',
            // `-mt-*` pulls the row into the panel's own padding so that, once stuck, it
            // covers content scrolling underneath instead of leaving a sliver above it.
            stickyHeader &&
              'sticky -top-4 z-20 -mx-4 -mt-4 bg-card px-4 pt-4 sm:-top-5 sm:-mx-5 sm:-mt-5 sm:px-5 sm:pt-5',
          )}
        >
          <div className="min-w-0">
            {/* The 44 px title row matches the 44 px × button box, so the title's
                centre and the icon's centre are the same horizontal line — also when
                a description sits below, because it lives outside this row. */}
            <div className="flex min-h-11 items-center">
              <h2 data-testid="dialog-title" className="text-base font-bold text-foreground">{title}</h2>
            </div>
            {description ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t('common.close')}
            data-testid="dialog-close"
            className="shrink-0"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}
