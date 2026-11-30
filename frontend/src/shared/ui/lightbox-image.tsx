import { useDirection } from '@radix-ui/react-direction';
import { ChevronLeft, ChevronRight, ImageOff, Loader2, X } from 'lucide-react';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Button } from './button';
import { useOverlayBehaviour } from './overlay-behaviour';
import { Skeleton } from './skeleton';

/**
 * ADR-0004 §3.3.6 — full-screen gallery / payment-receipt zoom.
 *
 * The dialog semantics, scroll lock, Escape handling, BackButton entry (exactly one)
 * and focus save/trap/restore come from `useOverlayBehaviour`; only the arrow keys and
 * the backdrop tap live here. Pinch-zoom is a CSS `transform` toggle on the image
 * (TD-12: no gesture library) and is reset on close.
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
}: LightboxImageProps) {
  const { t } = useTranslation();
  const direction = useDirection();
  const total = images.length;
  const active = open && total > 0;

  const { containerRef } = useOverlayBehaviour({ open: active, onClose });

  const [index, setIndex] = useState(() => clampIndex(initialIndex, total));
  const [loaded, setLoaded] = useState(false);
  const [errored, setErrored] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  // Reset position and zoom state every time the lightbox opens (or the source set
  // changes), so a previous zoom never leaks into the next viewing session.
  useEffect(() => {
    if (!active) {
      return;
    }
    setIndex(clampIndex(initialIndex, total));
    setLoaded(false);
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
    setLoaded(false);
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
      className="fixed inset-0 z-50 flex flex-col bg-background/95 backdrop-blur-sm"
    >
      <div className="safe-top flex shrink-0 items-center justify-between gap-3 px-2">
        <p className="type-caption min-w-0 truncate text-muted-foreground">{title}</p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label={t('common.close')}
        >
          <X className="size-5" aria-hidden="true" />
        </Button>
      </div>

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
              <ChevronLeft className="size-5" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('common.next')}
              onClick={() => goTo(currentIndex + 1)}
              className="absolute end-1 top-1/2 z-10 -translate-y-1/2"
            >
              <ChevronRight className="size-5" aria-hidden="true" />
            </Button>
          </>
        ) : null}

        <div
          className="relative flex size-full touch-pan-y items-center justify-center overflow-hidden"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onClose();
            }
          }}
        >
          {!loaded && !errored ? (
            <>
              <Skeleton aria-hidden="true" className="absolute inset-0 size-full rounded-xl" />
              <Loader2
                className="absolute size-6 animate-spin text-muted-foreground"
                aria-hidden="true"
              />
            </>
          ) : null}

          {errored ? (
            <div role="alert" className="flex flex-col items-center gap-2 text-muted-foreground">
              <ImageOff className="size-8" aria-hidden="true" />
              <p className="type-caption text-center">{t('app.errorGeneric')}</p>
            </div>
          ) : (
            <img
              src={current?.src}
              alt={current?.alt ?? ''}
              draggable={false}
              onLoad={() => setLoaded(true)}
              onError={() => {
                setErrored(true);
                setLoaded(false);
              }}
              onDoubleClick={() => setZoomed((previous) => !previous)}
              className={cn(
                'max-h-full max-w-full touch-none select-none object-contain transition-transform duration-200 ease-out',
                zoomed ? 'scale-150' : 'scale-100',
              )}
            />
          )}
        </div>
      </div>

      <div className="safe-bottom flex shrink-0 items-center justify-center px-4">
        <span aria-live="polite" className="tabular-nums type-caption text-muted-foreground">
          {currentIndex + 1} / {total}
        </span>
      </div>
    </div>
  );
}
