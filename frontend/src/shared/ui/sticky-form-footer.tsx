import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

/**
 * Sticky form action bar (DESIGN_SPEC §6.7 "Discard + Save").
 *
 * Two mount contexts:
 *  - default: inside an overlay scroll container (e.g. the product ModalDialog),
 *    where it sticks to the bottom of that container — `bottom-0` + safe-area.
 *  - `raised`: on a page-level form in the merchant/storefront shell, where the
 *    fixed bottom navigation (56 px `min-h-14`, P0-2) would otherwise slide over
 *    the save bar. The offset clears the nav height plus
 *    `safe-area-inset-bottom`, and §5 maps sticky chrome to `z-30`.
 */
export function StickyFormFooter({
  children,
  className,
  raised = false,
}: {
  children: ReactNode;
  className?: string;
  /** Stick above the fixed bottom navigation instead of the scroll container's edge. */
  raised?: boolean;
}) {
  return (
    <footer
      data-raised={raised || undefined}
      className={cn(
        'sticky z-30 -mx-4 border-t border-border bg-card px-4 pt-2 [&_button]:min-h-11',
        raised
          ? 'bottom-[calc(3.5rem+env(safe-area-inset-bottom))] pb-2'
          : 'bottom-0 pb-[max(env(safe-area-inset-bottom),0.5rem)]',
        className,
      )}
    >
      {children}
    </footer>
  );
}
