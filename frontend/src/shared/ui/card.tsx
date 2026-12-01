import type { HTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

/**
 * DESIGN_SPEC §4/§6.7 card surface: 16px radius (`rounded-card`, §4 radius role),
 * neutral border, elevated surface (`--card`). Token migration only — the
 * component API (`Card`/`CardHeader`/`CardTitle`/`CardDescription`) is unchanged
 * so the Chunk 2-5 pages keep compiling.
 */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('rounded-card border border-border bg-card p-4 text-card-foreground', className)}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mb-3 flex flex-col gap-1', className)} {...props} />;
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-card-title text-foreground', className)} {...props} />;
}

export function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-caption text-muted-foreground', className)} {...props} />;
}
