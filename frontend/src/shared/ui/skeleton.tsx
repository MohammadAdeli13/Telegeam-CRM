import type { HTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('animate-pulse rounded-badge bg-muted', className)} {...props} />;
}

/**
 * ADR-0004 §3.3.2 — content-shaped placeholders.
 *
 * Every shape is decorative (`aria-hidden`, never focusable). The accessible
 * announcement belongs to `SkeletonGroup`, which carries `role="status"`,
 * `aria-busy="true"` and an `aria-label` (default `t('app.loading')`).
 * Shapes mirror the real row/card structure so the layout does not jump (± 2 px).
 */

export function SkeletonCard({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn('overflow-hidden rounded-card border border-border bg-card', className)}
    >
      <Skeleton aria-hidden="true" className="aspect-[4/5] w-full rounded-none" />
      <div className="space-y-1.5 p-3">
        <Skeleton aria-hidden="true" className="h-5 w-4/5" />
        <Skeleton aria-hidden="true" className="h-5 w-2/5" />
      </div>
    </div>
  );
}

export function SkeletonRow({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'flex items-center gap-3 rounded-card border border-border bg-card p-3',
        className,
      )}
    >
      <Skeleton aria-hidden="true" className="size-12 shrink-0 rounded-control" />
      <div className="min-w-0 flex-1 space-y-1.5 self-start pt-1">
        <Skeleton aria-hidden="true" className="h-5 w-1/2" />
        <Skeleton aria-hidden="true" className="h-4 w-1/3" />
      </div>
      <Skeleton aria-hidden="true" className="h-6 w-14 shrink-0 rounded-full" />
    </div>
  );
}

export function SkeletonDetail({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn('space-y-3', className)}>
      <Skeleton aria-hidden="true" className="aspect-[4/5] w-full rounded-control" />
      <div className="space-y-2">
        <Skeleton aria-hidden="true" className="h-6 w-2/3" />
        <Skeleton aria-hidden="true" className="tabular-nums h-5 w-1/3" />
        <Skeleton aria-hidden="true" className="h-4 w-full" />
        <Skeleton aria-hidden="true" className="h-4 w-5/6" />
      </div>
    </div>
  );
}

export function SkeletonGallery({ count = 3, className }: { count?: number; className?: string }) {
  return (
    <div aria-hidden="true" className={cn('grid grid-cols-2 gap-2 sm:grid-cols-3', className)}>
      {Array.from({ length: Math.max(1, count) }).map((_, index) => (
        <Skeleton key={index} aria-hidden="true" className="aspect-[4/5] w-full rounded-control" />
      ))}
    </div>
  );
}

const GROUP_LAYOUT: Record<'card' | 'row' | 'detail' | 'gallery', string> = {
  card: 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4',
  row: 'space-y-2',
  detail: 'space-y-4',
  gallery: 'grid grid-cols-2 gap-2 sm:grid-cols-3',
};

export function SkeletonGroup({
  variant,
  count = 3,
  label,
}: {
  variant: 'card' | 'row' | 'detail' | 'gallery';
  count?: number;
  label?: string;
}) {
  const { t } = useTranslation();
  const items = Array.from({ length: Math.max(1, count) });

  return (
    <div role="status" aria-busy="true" aria-label={label ?? t('app.loading')}>
      <div className={GROUP_LAYOUT[variant]}>
        {variant === 'detail' ? (
          <SkeletonDetail />
        ) : (
          items.map((_, index) => {
            if (variant === 'card') {
              return <SkeletonCard key={index} />;
            }
            if (variant === 'row') {
              return <SkeletonRow key={index} />;
            }
            return (
              <Skeleton key={index} aria-hidden="true" className="aspect-[4/5] w-full rounded-control" />
            );
          })
        )}
      </div>
    </div>
  );
}
