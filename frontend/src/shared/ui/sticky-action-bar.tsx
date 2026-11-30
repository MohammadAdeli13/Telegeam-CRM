import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';

/**
 * ADR-0004 §3.3.3 — the in-DOM primary action bar (never `MainButton`, O-5).
 *
 * Layout contract: `position: sticky; bottom: 0`, surface fill with backdrop blur,
 * top hairline, safe-area bottom padding, min height 56 px. It publishes its measured
 * height as `--sticky-bar-height` on its scroll container through exactly one
 * `ResizeObserver` that is disconnected on unmount, so the last list item can carry
 * `padding-bottom: var(--sticky-bar-height)` and is never hidden behind the bar.
 */
export interface StickyActionBarProps {
  /** 1 primary + at most 1 secondary action. */
  children: ReactNode;
  /** `true` while an overlay is open: renders `null` (O-9, two bars never stack). */
  hidden?: boolean;
  /** `aria-label` for the `role="group"` wrapper. */
  label?: string;
  className?: string;
}

const SCROLLING_OVERFLOW = new Set(['auto', 'scroll', 'overlay']);

/**
 * The nearest scrolling ancestor, falling back to the document root (the page
 * scroller is `documentElement` in a Mini App WebView).
 */
function findScrollContainer(start: HTMLElement): HTMLElement {
  let node: HTMLElement | null = start.parentElement;
  while (node) {
    const overflowY = window.getComputedStyle(node).overflowY;
    if (SCROLLING_OVERFLOW.has(overflowY)) {
      return node;
    }
    node = node.parentElement;
  }
  return document.documentElement;
}

export function StickyActionBar({ children, hidden = false, label, className }: StickyActionBarProps) {
  const { t } = useTranslation();
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (hidden) {
      return;
    }
    const node = barRef.current;
    if (!node) {
      return;
    }
    const scrollContainer = findScrollContainer(node);

    const apply = (height: number) => {
      scrollContainer.style.setProperty(
        '--sticky-bar-height',
        `${Math.max(0, Math.round(height))}px`,
      );
    };

    // First paint before the observer fires (jsdom has no ResizeObserver at all).
    apply(node.getBoundingClientRect().height || node.offsetHeight);

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        scrollContainer.style.removeProperty('--sticky-bar-height');
      };
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        apply(entry.contentRect.height);
      }
    });
    observer.observe(node);

    return () => {
      observer.disconnect();
      scrollContainer.style.removeProperty('--sticky-bar-height');
    };
  }, [hidden]);

  if (hidden) {
    return null;
  }

  return (
    <div
      ref={barRef}
      role="group"
      aria-label={label ?? t('common.actions')}
      className={cn(
        'sticky bottom-0 z-30 flex min-h-14 items-center justify-between gap-2 border-t border-border bg-surface/95 px-4 pt-3 backdrop-blur',
        'pb-[max(0.75rem,env(safe-area-inset-bottom))]',
        className,
      )}
    >
      {children}
    </div>
  );
}
