import type { InputHTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

/**
 * `ref` is a plain prop in React 19, so the type is widened here (never a
 * wrapper component) — `MoneyInput` needs the node only to restore the caret
 * after a grouped re-render.
 */
export type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  ref?: Ref<HTMLInputElement>;
};

/**
 * DESIGN_SPEC §3/§4/§6.7 — 16px type (`text-base`) prevents WebView auto-zoom,
 * `min-h-11` is the 44px target, `border-input` is the ≥ 3:1 control boundary,
 * and the focus ring is the shared `--ring` contract.
 */
export function Input({ className, ...props }: InputProps) {
  return (
    <input
      className={cn(
        'flex min-h-11 w-full rounded-control border border-input bg-background px-3 py-2 text-base text-foreground',
        'transition-colors duration-150 placeholder:text-muted-foreground motion-reduce:transition-none',
        'focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        'aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}
