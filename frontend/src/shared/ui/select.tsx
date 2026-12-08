import { ChevronDown } from '@/shared/ui/icons';
import type { SelectHTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

export type SelectProps = SelectHTMLAttributes<HTMLSelectElement>;

/**
 * DESIGN_SPEC §3/§4 — same field contract as `Input` (16px type, 44px target,
 * `border-input`), with the chevron placed logically (`end-3`) so it mirrors in RTL.
 */
export function Select({ className, children, ...props }: SelectProps) {
  return (
    <div className="relative">
      <select
        className={cn(
          'flex min-h-11 w-full cursor-pointer appearance-none rounded-control border border-input bg-background ps-3 pe-10 py-2 text-base text-foreground',
          'transition-colors duration-150 motion-reduce:transition-none',
          'focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          'disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        strokeWidth={1.75}
        aria-hidden="true"
      />
    </div>
  );
}
