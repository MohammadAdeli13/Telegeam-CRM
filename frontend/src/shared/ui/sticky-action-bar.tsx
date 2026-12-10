import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';

/**
 * The in-DOM primary action bar of a mobile screen (DESIGN_SPEC §4 fixed bars,
 * §5 sticky chrome = `z-30`; ADR-0004 §3.3.3 — never `MainButton`, O-5).
 *
 * Position contract: `fixed inset-x-0 bottom-0 z-30`, `bg-card`, one top
 * hairline, `safe-bottom` padding so the CTA never sits under the WebView's home
 * indicator. A caller that needs the bar above the storefront tab bar overrides
 * `bottom` through `className` (the tab bar is 3.5rem tall).
 *
 * **Content padding:** because the bar is `fixed`, the scrolling content must
 * reserve the space itself — add `pb-24` to the page's main region (the bar is
 * ≤ 96 px including the safe area). The same height is also published as
 * `--sticky-bar-height` on the nearest scrolling ancestor through one
 * `ResizeObserver`, so a list can use
 * `padding-bottom: var(--sticky-bar-height)` when its height is dynamic.
 *
 * Slots: `summary` is the optional start slot (price / line total — `tabular-nums`
 * belongs to the consumer's markup), `children` is the action area and must
 * contain a CTA of at least 44 px (`min-h-11`).
 */
export interface StickyActionBarProps {
  /** Actions: 1 primary + at most 1 secondary, each ≥ 44 px tall. */
  children: ReactNode;
  /** Optional start slot: price, line total, item count. */
  summary?: ReactNode;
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

export function StickyActionBar({
  children,
  summary,
  hidden = false,
  label,
  className,
}: StickyActionBarProps) {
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
      // Prefer the border-box height: `contentRect` excludes the bar's own padding,
      // which under-reports the space content must reserve (96 px vs 117 px real).
      // jsdom reports a 0 rect, so the observer payload is the fallback there.
      const borderBox = node.getBoundingClientRect().height;
      apply(borderBox > 0 ? borderBox : (entries[0]?.contentRect.height ?? 0));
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
        'fixed inset-x-0 bottom-0 z-30 flex min-h-14 items-center justify-between gap-3 border-t border-border bg-card px-4 pt-3 pb-[max(0.5rem,var(--app-safe-bottom))]',
        className,
      )}
    >
      {summary ? (
        <>
          <div className="min-w-0">{summary}</div>
          <div className="flex shrink-0 items-center gap-2">{children}</div>
        </>
      ) : (
        // Legacy call shape: children are the bar's own two flex items, so the
        // wrapper must not re-group them (`justify-between` stays in charge).
        children
      )}
    </div>
  );
}
