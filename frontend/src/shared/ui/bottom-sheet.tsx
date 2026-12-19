import { X } from '@/shared/ui/icons';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { Button } from './button';
import { useOverlayBehaviour } from './overlay-behaviour';

/**
 * ADR-0004 §3.3.1 — mobile-native bottom sheet.
 *
 * Built on the single overlay arbiter (§3.4): scroll lock, Escape, BackButton and
 * focus save/restore/trap all come from `useOverlayBehaviour`; this component adds
 * no keydown, scroll-lock or BackButton code of its own (O-1). `MainButton` is never
 * used — the sheet footer is in-DOM content (O-5).
 */
export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  /** `'tall'` => `max-h-[85dvh]`, so the footer CTA stays reachable with the keyboard open. */
  size?: 'auto' | 'tall';
  /** Default `true`. When `false`, Escape and the backdrop are inert; the close controls stay. */
  dismissible?: boolean;
  className?: string;
  /**
   * v0.5.0 item 7 — extra classes for the title block only. A sheet whose first
   * fields sit directly under the title (the coupon form) passes a divider so
   * scrolled content never reads as part of the heading; every other sheet keeps
   * the borderless header.
   */
  headerClassName?: string;
}

export function BottomSheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'auto',
  dismissible = true,
  className,
  headerClassName,
}: BottomSheetProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const [entered, setEntered] = useState(false);

  const { containerRef } = useOverlayBehaviour({ open, onClose, dismissible });

  // Entrance motion is a transform/opacity CSS transition only (ADR universal motion
  // rule). One rAF so the first paint happens at translate-y-full before transitioning.
  useEffect(() => {
    if (!open) {
      setEntered(false);
      return;
    }
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/55" /* design-tokens-allow: sheet scrim matches the modal scrim (55% black over any page); DESIGN_SPEC §2 defines no scrim token and §2 is frozen (P1-3) */
      onClick={(event) => {
        // Backdrop only: clicks inside the sheet have a different target.
        if (!dismissible || event.target !== event.currentTarget) {
          return;
        }
        onClose();
      }}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          // v0.8.1 §D1 — a bottom-anchored sheet never touches the top safe area,
          // so `pt-[var(--app-safe-top)]` was dead space above the drag handle;
          // the panel starts at its own top edge and the close button rides the
          // real top (`top-3`). The bottom floor stays on the footer/body.
          'relative flex w-full max-w-lg flex-col rounded-t-card border-t border-border bg-card text-foreground shadow-xl transition-[transform,opacity] duration-200 ease-out',
          entered ? 'translate-y-0 opacity-100' : 'translate-y-full opacity-0',
          size === 'tall' ? 'max-h-[85dvh]' : 'max-h-[70dvh]',
          footer ? 'pb-0' : 'pb-[max(0.5rem,var(--app-safe-bottom))]',
          className,
        )}
      >
        {/* Drag handle — a real button, 44 px tall, so the gesture is also a keyboard exit. */}
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="flex min-h-11 w-full shrink-0 cursor-pointer items-center justify-center"
        >
          <span className="h-1 w-10 rounded-full bg-border" aria-hidden="true" />
        </button>

        <div className={cn('flex items-start gap-3 px-4 pb-2 pe-14', headerClassName)}>
          <div className="min-w-0 space-y-0.5">
            <h2 id={titleId} className="text-section-title text-start text-foreground">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="text-caption text-start text-muted-foreground">
                {description}
              </p>
            ) : null}
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label={t('common.close')}
          className="absolute end-3 top-3"
        >
          <X className="size-4" aria-hidden="true" />
        </Button>

        {/* P0-3 — the scroll region keeps safe bottom room so the LAST field is
            scrollable into view, and the footer is a bordered SIBLING (never a
            child) of this scroller, so content can never sit behind it. */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">{children}</div>

        {footer ? (
          <div className="shrink-0 border-t border-border px-4 pb-[max(0.75rem,var(--app-safe-bottom))] pt-3">{footer}</div>
        ) : null}
      </div>
    </div>
  );
}
