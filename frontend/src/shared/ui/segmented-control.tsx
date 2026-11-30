import { useDirection } from '@radix-ui/react-direction';
import { useRef, type KeyboardEvent } from 'react';
import { cn } from '@/shared/lib/cn';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Skeleton } from './skeleton';

/**
 * ADR-0004 §3.3.4 — 2–4 mutually exclusive views (merchant tabs, `sortBy`,
 * payment method). Roving tabindex, direction-aware arrow keys, CSS-only indicator.
 */
export interface SegmentedControlOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<SegmentedControlOption<T>>;
  /** Required — no unlabelled control. */
  ariaLabel: string;
  /** `'md'` (default) is the 44 px touch size and the mobile default. */
  size?: 'sm' | 'md';
  className?: string;
  /**
   * Additive to the ADR props: §3.3.4 lists a `loading` state but no prop to drive it,
   * so the caller flips this boolean and gets a same-height `Skeleton`.
   */
  loading?: boolean;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  size = 'md',
  className,
  loading = false,
}: SegmentedControlProps<T>) {
  const direction = useDirection();
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const total = options.length;
  const selectedIndex = options.findIndex((option) => option.value === value);
  const resolvedIndex = selectedIndex >= 0 ? selectedIndex : 0;

  // The indicator's transform is the only place a sign depends on direction (§3.3.4).
  const step = direction === 'rtl' ? -1 : 1;

  const select = (index: number) => {
    const option = options[index];
    if (!option || option.disabled || option.value === value) {
      return;
    }
    triggerHaptic('selection');
    onChange(option.value);
    optionRefs.current[index]?.focus();
  };

  const nextEnabled = (from: number, delta: number): number => {
    if (total === 0) {
      return from;
    }
    let index = from;
    for (let attempt = 0; attempt < total; attempt += 1) {
      index = (index + delta + total) % total;
      if (!options[index]?.disabled) {
        return index;
      }
    }
    return from;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const forwardKey = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const backwardKey = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    let target: number | null = null;

    if (event.key === forwardKey || event.key === 'ArrowDown') {
      target = nextEnabled(resolvedIndex, 1);
    } else if (event.key === backwardKey || event.key === 'ArrowUp') {
      target = nextEnabled(resolvedIndex, -1);
    } else if (event.key === 'Home') {
      target = nextEnabled(-1, 1);
    } else if (event.key === 'End') {
      target = nextEnabled(total, -1);
    }

    if (target === null) {
      return;
    }
    event.preventDefault();
    select(target);
  };

  if (loading) {
    return (
      <div role="status" aria-busy="true" aria-label={ariaLabel} className={cn('w-full', className)}>
        <Skeleton aria-hidden="true" className={size === 'sm' ? 'h-11 w-full' : 'h-[52px] w-full'} />
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn(
        'no-scrollbar relative flex snap-x overflow-x-auto rounded-xl border border-border-strong bg-surface p-1',
        className,
      )}
    >
      {total > 0 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-1 start-1 rounded-lg bg-primary shadow-xs transition-transform duration-200 ease-out"
          style={{
            width: `calc((100% - 0.5rem) / ${total})`,
            transform: `translateX(${step * resolvedIndex * 100}%)`,
          }}
        />
      ) : null}

      {options.map((option, index) => {
        const isSelected = index === resolvedIndex;
        const isTabStop = selectedIndex >= 0 ? index === selectedIndex : index === resolvedIndex;

        return (
          <button
            key={option.value}
            ref={(node) => {
              optionRefs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={isSelected}
            aria-disabled={option.disabled || undefined}
            disabled={option.disabled}
            tabIndex={isTabStop ? 0 : -1}
            onClick={() => select(index)}
            className={cn(
              'relative z-10 flex flex-1 basis-0 cursor-pointer snap-start items-center justify-center whitespace-nowrap rounded-lg px-3 text-sm font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50',
              size === 'sm' ? 'min-h-9' : 'min-h-11',
              isSelected ? 'text-primary-foreground' : 'text-foreground',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
