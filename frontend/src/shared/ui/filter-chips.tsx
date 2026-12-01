import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import { triggerHaptic } from '@/shared/lib/telegram';

/**
 * Horizontal chip strip (DESIGN_SPEC §6.3 filter row; ADR-0004 §3.3.5).
 *
 * `multi` renders `<button aria-pressed>` chips; `single` renders a
 * `role="radiogroup"` of `role="radio"` chips. The scroll container is a labelled
 * `role="group"` that is keyboard-focusable so a keyboard user can pan it.
 *
 * Contract:
 *  - active chip = `bg-primary-soft text-primary-soft-foreground` (§2/§6.3);
 *    inactive = `border-border bg-card`, hover `bg-muted`.
 *  - every chip is a ≥ 44 px target (`min-h-11`) and never wraps
 *    (`no-scrollbar`, `shrink-0`).
 *  - logical spacing only (`px-*`, `gap-*`, `snap-start`), so the strip mirrors
 *    under `dir="rtl"` with no per-chip overrides.
 */
export interface FilterChipOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  disabled?: boolean;
}

export interface FilterChipsProps<T extends string> {
  options: ReadonlyArray<FilterChipOption<T>>;
  selected: ReadonlyArray<T>;
  onToggle: (value: T) => void;
  /** Default `'multi'`. */
  mode?: 'multi' | 'single';
  ariaLabel: string;
  /** Renders a «همه» reset chip at the logical start. */
  onClear?: () => void;
}

const CHIP_BASE =
  'inline-flex min-h-11 shrink-0 cursor-pointer snap-start items-center gap-1.5 rounded-full border px-3 text-body font-medium transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

function chipClassName(active: boolean, disabled?: boolean): string {
  return cn(
    CHIP_BASE,
    active
      ? 'border-primary-soft bg-primary-soft font-semibold text-primary-soft-foreground'
      : 'border-border bg-card text-foreground hover:bg-muted',
    disabled && 'pointer-events-none opacity-50',
  );
}

export function FilterChips<T extends string>({
  options,
  selected,
  onToggle,
  mode = 'multi',
  ariaLabel,
  onClear,
}: FilterChipsProps<T>) {
  const { t, i18n } = useTranslation();

  // Empty state: renders nothing (§3.3.5).
  if (options.length === 0) {
    return null;
  }

  const isSingle = mode === 'single';
  const isResetActive = selected.length === 0;

  const handleToggle = (value: T) => {
    triggerHaptic('selection');
    onToggle(value);
  };

  const handleClear = () => {
    triggerHaptic('selection');
    onClear?.();
  };

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      tabIndex={0}
      className="no-scrollbar flex snap-x items-center gap-2 overflow-x-auto pb-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <div
        role={isSingle ? 'radiogroup' : undefined}
        aria-label={isSingle ? ariaLabel : undefined}
        className="flex snap-x items-center gap-2"
      >
        {onClear ? (
          <button
            type="button"
            {...(isSingle
              ? { role: 'radio', 'aria-checked': isResetActive, tabIndex: isResetActive ? 0 : -1 }
              : { 'aria-pressed': isResetActive })}
            onClick={handleClear}
            className={chipClassName(isResetActive)}
          >
            {t('common.all')}
          </button>
        ) : null}

        {options.map((option) => {
          const active = selected.includes(option.value);
          return (
            <button
              key={option.value}
              type="button"
              disabled={option.disabled}
              aria-disabled={option.disabled || undefined}
              {...(isSingle
                ? { role: 'radio', 'aria-checked': active, tabIndex: active ? 0 : -1 }
                : { 'aria-pressed': active })}
              onClick={() => handleToggle(option.value)}
              className={chipClassName(active, option.disabled)}
            >
              <span>{option.label}</span>
              {option.count !== undefined ? (
                <span className="tabular-nums text-caption opacity-70">
                  {formatNumber(option.count, i18n.language)}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
