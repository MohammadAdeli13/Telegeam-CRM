import { useDirection } from '@radix-ui/react-direction';
import { useRef, type KeyboardEvent } from 'react';
import { cn } from '@/shared/lib/cn';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Skeleton } from './skeleton';

/**
 * 2–4 mutually exclusive views (DESIGN_SPEC §6.3 segmented filter tabs;
 * ADR-0004 §3.3.4): catalog sort order, merchant sub-views, payment method.
 *
 * Semantics — **radiogroup**, deliberately, not `tablist`:
 * a segmented control picks a value for the surrounding view, it does not swap a
 * `tabpanel` beside it. `role="radio"` + `aria-checked` is what a screen reader
 * announces as "one of N, this one selected", and it keeps the roving tabindex
 * contract (one tab stop for the group, arrow keys move + select) without
 * inventing a panel id that does not exist.
 *
 * Contract:
 *  - outer pill: `rounded-control border border-border bg-card p-1` (§6.3);
 *  - active segment: `bg-primary-soft text-primary-soft-foreground rounded-control
 *    font-semibold` — a fill, not a sliding `transform` indicator, so there is no
 *    direction-dependent sign and nothing to mirror in RTL;
 *  - arrow keys are direction-aware (in RTL, ArrowLeft is "forward");
 *  - `md` is the 44 px touch size; `sm` (`min-h-9`) is only for dense desktop rows.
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
  /** Same-height skeleton while the option set is still loading. */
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
        'no-scrollbar flex snap-x gap-1 overflow-x-auto rounded-control border border-border bg-card p-1',
        className,
      )}
    >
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
              'flex flex-1 basis-0 cursor-pointer snap-start items-center justify-center whitespace-nowrap rounded-control px-3 transition-colors duration-150 motion-reduce:transition-none',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
              'disabled:cursor-not-allowed disabled:opacity-50',
              size === 'sm' ? 'min-h-9 text-caption' : 'min-h-11 text-body',
              isSelected
                ? 'bg-primary-soft font-semibold text-primary-soft-foreground'
                : 'font-medium text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
