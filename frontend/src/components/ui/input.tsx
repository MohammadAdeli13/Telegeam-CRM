import type { InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export type InputProps = InputHTMLAttributes<HTMLInputElement>;

/**
 * DESIGN_SPEC §3/§6.7 — 16px text (`text-base`) prevents iOS/WebView auto-zoom;
 * `border-input` is the ≥ 3:1 control boundary, no shadow.
 */
export function Input({ className, type = 'text', ...props }: InputProps) {
  return (
    <input
      type={type}
      className={cn(
        'h-11 w-full rounded-control border border-input bg-background px-3 text-base text-foreground',
        'transition-colors duration-150 placeholder:text-muted-foreground motion-reduce:transition-none',
        'focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        'aria-invalid:border-destructive disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}
