import type { LabelHTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

/** D-C5-5 — the public prop type the deleted `components/ui/label` duplicate exported. */
export type LabelProps = LabelHTMLAttributes<HTMLLabelElement>;

/** DESIGN_SPEC §6.7 — persistent label above the field, never placeholder-only. */
export function Label({ className, ...props }: LabelProps) {
  return <label className={cn('mb-1.5 block text-label text-foreground', className)} {...props} />;
}
