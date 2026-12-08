import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export function StickyFormFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <footer className={cn('sticky bottom-0 z-10 -mx-4 border-t border-border bg-card px-4 pb-[max(env(safe-area-inset-bottom),0.5rem)] pt-2 [&_button]:min-h-11', className)}>
      {children}
    </footer>
  );
}
