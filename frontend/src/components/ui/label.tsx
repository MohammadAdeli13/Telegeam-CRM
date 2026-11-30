import * as LabelPrimitive from '@radix-ui/react-label';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export type LabelProps = ComponentProps<typeof LabelPrimitive.Root>;

/** DESIGN_SPEC §6.7 — persistent label above every field, never placeholder-only. */
export function Label({ className, ...props }: LabelProps) {
  return (
    <LabelPrimitive.Root
      className={cn('mb-1.5 block text-label text-foreground peer-disabled:opacity-50', className)}
      {...props}
    />
  );
}
