import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

/**
 * DESIGN_SPEC §2 + Wave 9 §1.3 — each semantic variant is a *subtle pill*: the
 * role tint plus a hairline rim, so a status chip stays structurally distinct
 * from a filled `bg-primary` action even after the theme engine shifts the hue.
 * Filled primary stays for actions only.
 *
 * ui-light-mode §5 — the rim is 10 % of the role foreground, not 40 %: at 40 %
 * every chip in the day palette wore a dark outline that read as a wireframe
 * frame around a soft fill. The role tint itself carries the identity now.
 */
const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-badge border px-2.5 py-0.5 text-caption font-medium',
  {
    variants: {
      variant: {
        default: 'border-primary-soft-foreground/10 bg-primary-soft text-primary-soft-foreground',
        secondary: 'border-border bg-muted text-foreground',
        success: 'border-success-foreground/10 bg-success-soft text-success-foreground',
        warning: 'border-warning-foreground/10 bg-warning-soft text-warning-foreground',
        info: 'border-info-foreground/10 bg-info-soft text-info-foreground',
        destructive: 'border-destructive-soft-foreground/10 bg-destructive-soft text-destructive-soft-foreground',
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
