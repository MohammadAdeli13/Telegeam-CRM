import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

/** Text-only status labels — never colour alone (DESIGN_SPEC §2 contrast invariant). */
const badgeVariants = cva('inline-flex items-center gap-1 rounded-badge px-2 py-0.5 text-caption font-medium', {
  variants: {
    variant: {
      default: 'bg-primary-soft text-primary-soft-foreground',
      success: 'bg-success-soft text-success-foreground',
      warning: 'bg-warning-soft text-warning-foreground',
      destructive: 'bg-destructive-soft text-destructive-soft-foreground',
      outline: 'border border-border bg-card text-foreground',
    },
  },
  defaultVariants: {
    variant: 'default',
  },
});

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
