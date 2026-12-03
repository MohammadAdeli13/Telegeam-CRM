import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

/**
 * DESIGN_SPEC v1 shell button.
 *
 * Geometry is unchanged from v0.2.5 (`min-h-11` 44px target, 12px control radius,
 * `active:scale-[0.98]`); only the colour and type layer moved onto `tokens.css`,
 * so every colour name now resolves to its §2 token and the §3 type roles replace
 * the ad-hoc text sizes.
 */
const buttonVariants = cva(
  [
    'inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-control text-body font-medium',
    'transition-colors duration-150 active:scale-[0.98] motion-reduce:transition-none',
    'disabled:pointer-events-none disabled:opacity-50',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
  ].join(' '),
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        secondary: 'bg-muted text-foreground hover:bg-muted/80',
        outline: 'border border-border bg-card text-foreground hover:bg-muted',
        ghost: 'text-foreground hover:bg-muted',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
      },
      size: {
        default: 'px-4 py-2.5',
        sm: 'min-h-11 px-3 py-2 text-caption',
        // D-C5-5 — the entry routes' 48px CTA. `font-normal` (400) is pinned here
        // because the canonical base carries `font-medium` while the deleted
        // duplicate inherited 400 from `text-body`; only `/auth`, `/onboarding`
        // and `/open-in-telegram` use `lg`, so no merchant/storefront weight moves.
        lg: 'min-h-12 px-5 text-input font-normal',
        icon: 'size-11 p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return <Comp className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}
