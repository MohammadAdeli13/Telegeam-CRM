import * as AccordionPrimitive from '@radix-ui/react-accordion';
import { ChevronDown } from '@/shared/ui/icons';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

/** DESIGN_SPEC §6.5 — mobile accordion data list rows. */
export function AccordionItem({ className, ...props }: ComponentProps<typeof AccordionPrimitive.Item>) {
  return <AccordionPrimitive.Item className={cn('border-b border-border', className)} {...props} />;
}

export function AccordionTrigger({ className, children, ...props }: ComponentProps<typeof AccordionPrimitive.Trigger>) {
  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        className={cn(
          'group flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 py-3',
          'text-start text-card-title text-foreground',
          'transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none',
          'disabled:pointer-events-none disabled:opacity-50',
          FOCUS_RING,
          className,
        )}
        {...props}
      >
        {children}
        <ChevronDown
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-[250ms] ease-out group-data-[state=open]:rotate-180 motion-reduce:transition-none"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  );
}

export function AccordionContent({ className, children, ...props }: ComponentProps<typeof AccordionPrimitive.Content>) {
  return (
    <AccordionPrimitive.Content
      className={cn('ui-accordion-in overflow-hidden text-body text-foreground data-[state=closed]:hidden', className)}
      {...props}
    >
      <div className="pb-3">{children}</div>
    </AccordionPrimitive.Content>
  );
}

export const Accordion = AccordionPrimitive.Root;
