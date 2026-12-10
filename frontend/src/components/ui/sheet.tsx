import * as DialogPrimitive from '@radix-ui/react-dialog';
import { cva, type VariantProps } from 'class-variance-authority';
import { X } from '@/shared/ui/icons';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

/**
 * DESIGN_SPEC §5 — sheets live in the overlay layer (`z-40`); confirmation
 * dialogs own `z-50`. Sides are logical (`end`/`start`) so RTL mirrors for free.
 *
 * DESIGN_SPEC §4 — every trigger/close wrapper carries the 44×44px hit area
 * (`min-h-11 min-w-11`) so callers can pass bare `<Icon>` or bare text without
 * dropping below the touch-target floor.
 */
const sheetVariants = cva(
  'fixed z-40 flex flex-col gap-4 overflow-y-auto bg-card p-4 text-card-foreground shadow-lg transition-opacity duration-200 motion-reduce:transition-none',
  {
    variants: {
      side: {
        end: 'inset-y-0 end-0 w-[min(400px,90vw)] border-s border-border',
        start: 'inset-y-0 start-0 w-[min(400px,90vw)] border-e border-border',
        top: 'inset-x-0 top-0 border-b border-border',
        bottom:
          'inset-x-0 bottom-0 rounded-t-card border-t border-border pt-[var(--app-safe-top)] pb-[max(0.75rem,var(--app-safe-bottom))]',
      },
    },
    defaultVariants: {
      side: 'end',
    },
  },
);

export interface SheetContentProps
  extends ComponentProps<typeof DialogPrimitive.Content>,
    VariantProps<typeof sheetVariants> {}

export function Sheet(props: ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root {...props} />;
}

export function SheetTrigger({ className, ...props }: ComponentProps<typeof DialogPrimitive.Trigger>) {
  return (
    <DialogPrimitive.Trigger
      className={cn(
        'inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center px-3 rounded-control',
        'transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none',
        'disabled:pointer-events-none disabled:opacity-50',
        FOCUS_RING,
        className,
      )}
      {...props}
    />
  );
}

export function SheetClose({ className, ...props }: ComponentProps<typeof DialogPrimitive.Close>) {
  return (
    <DialogPrimitive.Close
      className={cn(
        'inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center px-3 rounded-control',
        'transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none',
        'disabled:pointer-events-none disabled:opacity-50',
        FOCUS_RING,
        className,
      )}
      {...props}
    />
  );
}

export function SheetPortal({ ...props }: ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal {...props} />;
}

export function SheetOverlay({ className, ...props }: ComponentProps<typeof DialogPrimitive.Overlay>) {
  return <DialogPrimitive.Overlay className={cn('fixed inset-0 z-40 bg-foreground/40', className)} {...props} />;
}

export function SheetContent({ className, side = 'end', children, ...props }: SheetContentProps) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <DialogPrimitive.Content className={cn(sheetVariants({ side }), className)} {...props}>
        {children}
      </DialogPrimitive.Content>
    </SheetPortal>
  );
}

export function SheetHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-1 pe-12', className)} {...props} />;
}

export function SheetTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn('text-section-title text-foreground', className)} {...props} />;
}

export function SheetDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn('text-caption text-muted-foreground', className)} {...props} />;
}

export function SheetFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('mt-auto flex items-center gap-2', className)} {...props} />;
}

/** Close affordance pinned to the inline-end corner of the panel. */
export function SheetCloseButton({ className, ...props }: ComponentProps<typeof DialogPrimitive.Close>) {
  return (
    <DialogPrimitive.Close
      type="button"
      aria-label="بستن"
      className={cn(
        'absolute end-3 top-[calc(0.75rem+var(--app-safe-top))] inline-flex size-11 min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-badge',
        'text-muted-foreground transition-transform duration-150 active:scale-[0.98] hover:bg-muted motion-reduce:transition-none',
        FOCUS_RING,
        className,
      )}
      {...props}
    >
      <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
    </DialogPrimitive.Close>
  );
}
