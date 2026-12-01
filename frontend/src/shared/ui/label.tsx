import type { LabelHTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

/** DESIGN_SPEC §6.7 — persistent label above the field, never placeholder-only. */
export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('mb-1.5 block text-label text-foreground', className)} {...props} />;
}
