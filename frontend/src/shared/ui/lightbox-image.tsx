import { useDirection } from '@radix-ui/react-direction';
import { ChevronLeft, ChevronRight, Download, ImageOff, X } from '@/shared/ui/icons';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { swipeDirection, type SwipePoint } from '@/shared/lib/swipe';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Button } from './button';
import { useOverlayBehaviour } from './overlay-behaviour';

/**
 * Full-screen image viewer (DESIGN_SPEC §5 modal layer = `z-50`; ADR-0004 §3.3.6).
 *
 * Overlay mechanics come from the repo's single overlay arbiter
 * (`useOverlayBehaviour`, ADR-0004 §3.4 / O-1…O-9): `role="dialog"` +
 * `aria-modal`, Escape dismiss, one Telegram BackButton entry per open, the
 * refcounted scroll lock, focus trap and focus restore — no local keydown /
 * scroll-lock / BackButton code here.
 *
 * Why not the Radix dialog primitive (the `components/ui/sheet` path): it is not
 * currently referenced by any runtime import, so pulling it in adds ~12.4 kB gzip
 * to the total JS bundle and breaks the DESIGN_SPEC §7 hard gate (measured:
 * total JS 298,262 B vs the 291,840 B ceiling). The arbiter already implements
 * the same dialog contract for 0 additional bytes; see the Chunk 2 report.
 *
 * On top of the arbiter:
 *  - arrow keys are direction-aware: "next" is ArrowRight in LTR and ArrowLeft in
 *    RTL, so the physical key always moves the way the reader expects;
 *  - the counter is `aria-live="polite"` + `tabular-nums`;
 *  - motion is `transform` only and is neutralised under `prefers-reduced-motion`
 *    (`motion-reduce:transition-none`);
 *
 * `showThumbnails` is opt-in (default `false`) so a receipt zoom needs no picker;
 * the product PDP enables it for multi-image products.
 *
 * Touch: the viewer never swallows a vertical gesture — the pan area is
 * `touch-pan-y`, no `preventDefault()` is issued, and a horizontal swipe (±40 px,
 * horizontal dominance) moves to the next/previous image through the same
 * direction-aware mapping as the arrow keys.
 */
export interface LightboxImageSource {
  src: string;
  alt: string;
}

export interface LightboxImageProps {
  open: boolean;
  onClose: () => void;
  images: ReadonlyArray<LightboxImageSource>;
  /** Default `0`. */
  initialIndex?: number;
  /** Optional heading, e.g. the product name or «فیش واریزی». */
  title?: string;
  /** Thumbnail strip under the image. Default `false`. */
  showThumbnails?: boolean;
  /**
   * Opt-in download control for the visible image (Wave 8, item 1). The overlay
   * stays the only viewer; the caller owns URL/naming/fallback policy.
   */
  onDownload?: (image: LightboxImageSource, index: number) => void;
  /** Optional compact content between the safe top bar and image. */
  topBanner?: ReactNode;
}

function clampIndex(index: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.min(Math.max(index, 0), total - 1);
}

export function LightboxImage({
  open,
  onClose,
  images,
  initialIndex = 0,
  title,
  showThumbnails = false,
  onDownload,
  topBanner,
}: LightboxImageProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const direction = useDirection();
  const total = images.length;
  const active = open && total > 0;

  const { containerRef } = useOverlayBehaviour({ open: active, onClose });

  const [index, setIndex] = useState(() => clampIndex(initialIndex, total));
  const [errored, setErrored] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const swipeStart = useRef<SwipePoint | null>(null);

  // Reset position and zoom state every time the lightbox opens (or the source
  // set changes), so a previous zoom never leaks into the next viewing session.
  useEffect(() => {
    if (!active) {
      return;
    }
    setIndex(clampIndex(initialIndex, total));
    setErrored(false);
    setZoomed(false);
  }, [active, initialIndex, total]);

  if (!active) {
    return null;
  }

  const currentIndex = clampIndex(index, total);
  const current = images[currentIndex];
  const hasMultiple = total > 1;

  const goTo = (target: number) => {
    if (!hasMultiple) {
      return;
    }
    setIndex((target + total) % total);
    setErrored(false);
    setZoomed(false);
    triggerHaptic('selection');
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Direction-aware meaning: in RTL the "next" image is the one to the left.
    const forwardKey = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const backwardKey = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';

    if (event.key === forwardKey) {
      event.preventDefault();
      goTo(currentIndex + 1);
      return;
    }
    if (event.key === backwardKey) {
      event.preventDefault();
      goTo(currentIndex - 1);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      goTo(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      goTo(total - 1);
    }
  };

  /**
   * Swipe → same "forward" mapping as the arrow keys. `goTo` clamps, so a swipe
   * past either end simply stays put. No `preventDefault()`: a vertical gesture
   * keeps scrolling and never turns into a slide change.
   */
  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start) {
      return;
    }
    const delta = swipeDirection(start, { x: event.clientX, y: event.clientY });
    if (delta === 0) {
      return;
    }
    const forward = direction === 'rtl' ? delta === 1 : delta === -1;
    goTo(currentIndex + (forward ? 1 : -1));
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={title ?? current?.alt ?? t('app.errorGeneric')}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="safe-bottom fixed inset-0 z-50 flex flex-col bg-background/95 backdrop-blur-sm focus-visible:outline-none"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 px-2 py-1 pt-[max(0.25rem,var(--app-safe-top))]">
        <p className="min-w-0 truncate text-caption text-muted-foreground">{title}</p>
        <div className="flex shrink-0 items-center gap-1">
          {onDownload && current ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => onDownload(current, currentIndex)}
              aria-label={t('common.downloadImage', {
                index: formatNumber(currentIndex + 1, lang),
              })}
            >
              <Download className="size-5" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {topBanner ? <div className="shrink-0 px-3 pb-2">{topBanner}</div> : null}

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2">
        {hasMultiple ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('common.previous')}
              onClick={() => goTo(currentIndex - 1)}
              className="absolute start-1 top-1/2 z-10 -translate-y-1/2"
            >
              <ChevronLeft
                className="size-5 rtl:rotate-180"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('common.next')}
              onClick={() => goTo(currentIndex + 1)}
              className="absolute end-1 top-1/2 z-10 -translate-y-1/2"
            >
              <ChevronRight
                className="size-5 rtl:rotate-180"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </Button>
          </>
        ) : null}

        <div
          onPointerDown={(event) => {
            swipeStart.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => {
            swipeStart.current = null;
          }}
          className="relative flex size-full touch-pan-y items-center justify-center overflow-hidden"
        >
          {errored ? (
            <div className="flex flex-col items-center gap-2 text-muted-foreground">
              <ImageOff className="size-8" strokeWidth={1.75} aria-hidden="true" />
              <p className="text-center text-caption">{t('app.errorGeneric')}</p>
            </div>
          ) : (
            <img
              src={current?.src}
              alt={current?.alt ?? ''}
              draggable={false}
              onError={() => {
                setErrored(true);
              }}
              onDoubleClick={() => setZoomed((previous) => !previous)}
              className={cn(
                'max-h-full max-w-full select-none object-contain transition-transform duration-200 ease-out motion-reduce:transition-none',
                zoomed ? 'scale-150' : 'scale-100',
              )}
            />
          )}
        </div>
      </div>

      {showThumbnails && hasMultiple ? (
        <ul className="no-scrollbar flex shrink-0 items-center justify-center gap-2 overflow-x-auto px-4 pt-2">
          {images.map((image, imageIndex) => (
            <li key={`${image.src}-${imageIndex}`} className="shrink-0">
              <button
                type="button"
                aria-label={t('common.imageNumber', { index: imageIndex + 1 })}
                aria-pressed={imageIndex === currentIndex}
                onClick={() => goTo(imageIndex)}
                className={cn(
                  'block size-14 cursor-pointer overflow-hidden rounded-control border bg-muted transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                  imageIndex === currentIndex ? 'border-primary' : 'border-border',
                )}
              >
                <img src={image.src} alt="" loading="lazy" className="size-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex shrink-0 items-center justify-center px-4 py-2">
        <span aria-live="polite" className="tabular-nums text-caption text-muted-foreground">
          {currentIndex + 1} / {total}
        </span>
      </div>
    </div>
  );
}
