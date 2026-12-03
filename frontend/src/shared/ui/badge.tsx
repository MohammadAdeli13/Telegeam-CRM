import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

/**
 * DESIGN_SPEC §2 — each variant is a *soft* tint paired with its own foreground
 * token, so contrast holds in both themes and status is never colour-alone.
 */
const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-badge border px-2.5 py-0.5 text-caption font-medium',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary-soft text-primary-soft-foreground',
        secondary: 'border-border bg-muted text-foreground',
        success: 'border-transparent bg-success-soft text-success-foreground',
        warning: 'border-transparent bg-warning-soft text-warning-foreground',
        destructive: 'border-transparent bg-destructive-soft text-destructive-soft-foreground',
        // D-C5-5 — the auth role pills' outline variant (the base already carries
        // `border`, so only the colour needs overriding).
        outline: 'border-border bg-card text-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, className }))} {...props} />;
}
