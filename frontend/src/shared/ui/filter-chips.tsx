import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import { triggerHaptic } from '@/shared/lib/telegram';

/**
 * ADR-0004 §3.3.5 — horizontal filter chips.
 *
 * `multi` renders `<button aria-pressed>`; `single` renders a `role="radiogroup"` of
 * `role="radio"` chips. The scroll container is a labelled `role="group"` that is
 * keyboard-focusable so a keyboard user can scroll it. Chips are ≥ 44 px tall and
 * scroll with `snap-x`/`no-scrollbar`, never wrap; order follows the document
 * direction so Persian reads RTL naturally.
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
  'inline-flex min-h-11 shrink-0 cursor-pointer snap-start items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors duration-150';

function chipClassName(active: boolean, disabled?: boolean): string {
  return cn(
    CHIP_BASE,
    active
      ? 'border-primary bg-primary text-primary-foreground'
      : 'border-border-strong bg-surface text-foreground hover:bg-surface-elevated',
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

  // §3.3.5 empty state: renders nothing.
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
      className="no-scrollbar flex snap-x items-center gap-2 overflow-x-auto pb-1"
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
                <span className="tabular-nums text-xs opacity-70">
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
