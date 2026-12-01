import * as TabsPrimitive from '@radix-ui/react-tabs';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

/** DESIGN_SPEC §6.3 — segmented filter tabs with an active soft-blue pill. */
export function TabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn(
        'inline-flex w-full items-center gap-1 overflow-x-auto rounded-control border border-border bg-card p-1 no-scrollbar',
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'inline-flex min-h-11 flex-1 items-center justify-center gap-1 rounded-badge px-3',
        'cursor-pointer text-caption font-semibold text-muted-foreground',
        'transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none',
        'data-[state=active]:bg-primary-soft data-[state=active]:text-primary-soft-foreground',
        'disabled:pointer-events-none disabled:opacity-50',
        FOCUS_RING,
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content className={cn('mt-3 ' + FOCUS_RING, className)} {...props} />
  );
}

export const Tabs = TabsPrimitive.Root;
