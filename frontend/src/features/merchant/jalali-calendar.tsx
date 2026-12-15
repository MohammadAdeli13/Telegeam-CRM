import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from '@/shared/ui/icons';
import { Button } from '@/shared/ui/button';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import {
  isoDateToJalali,
  jalaliToIsoDate,
  type JalaliDate,
} from '@/shared/lib/jalali';
import {
  daysInJalaliMonth,
  jalaliDayLabel,
  jalaliMonthGridStart,
  jalaliMonthTitle,
  PERSIAN_WEEKDAY_LETTERS,
  shiftJalaliMonth,
  todayJalali,
} from '@/features/coupons/jalali-grid';
// Side-effect import: the strings below live in the lazy v0.4.0 storefront bundle.
import '@/shared/lib/i18n-v070-storefront';

/**
 * v0.4.0 QA-sweep 6.2 — the Jalali month grid behind the coupon sheet's calendar icon.
 *
 * An *inline disclosure*, not an overlay: it renders inside the sheet's scroll region,
 * locks nothing, registers no BackButton and leaves focus inside the sheet's existing
 * trap (ADR-0004 §3.4 O-1 — nested overlays would let one Escape close both). Because of
 * that it swallows its own Escape in the capture phase, so closing the picker does not
 * also dismiss the sheet.
 *
 * Colours come from the semantic tokens only (`bg-card`, `border-border`, `bg-primary`),
 * so the three themes and the high-contrast palette need no extra branch. Direction is
 * inherited from the page: the grid runs RTL in `fa`, and «previous» points towards the
 * start of the line because the calendar is read in that direction. No date library: all
 * maths is in `jalali-grid.ts`.
 */
export interface JalaliCalendarProps {
  /** The grid's `id`, wired to the trigger's `aria-controls`. */
  id: string;
  language: string;
  /** Selected day as the API's `yyyy-mm-dd`, or `''`. */
  value: string;
  /** A tapped day (`yyyy-mm-dd`) or `''` for «پاک کردن تاریخ». */
  onSelect: (isoDate: string) => void;
  onClose: () => void;
}

export function JalaliCalendar({ id, language, value, onSelect, onClose }: JalaliCalendarProps) {
  const { t } = useTranslation();
  const selected = isoDateToJalali(value);
  const [visible, setVisible] = useState<Pick<JalaliDate, 'jy' | 'jm'>>(() => {
    const anchor = selected ?? todayJalali();
    return anchor ? { jy: anchor.jy, jm: anchor.jm } : { jy: 1400, jm: 1 };
  });
  const gridRef = useRef<HTMLDivElement>(null);
  const today = todayJalali();

  // Opening the picker moves focus to the selected day (or to day 1), so a keyboard user
  // lands inside the grid instead of having to Tab through the whole sheet first.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) {
      return;
    }
    const target =
      grid.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ??
      grid.querySelector<HTMLButtonElement>('button');
    target?.focus({ preventScroll: true });
  }, [visible.jy, visible.jm]);

  const dayCount = daysInJalaliMonth(visible.jy, visible.jm);
  const blanks = jalaliMonthGridStart(visible.jy, visible.jm);
  const selectedKey = selected ? `${selected.jy}-${selected.jm}-${selected.jd}` : '';

  const handleSelect = (day: number) => {
    const iso = jalaliToIsoDate({ jy: visible.jy, jm: visible.jm, jd: day });
    if (iso) {
      onSelect(iso);
      onClose();
    }
  };

  return (
    <div
      id={id}
      role="group"
      aria-label={t('merchant.coupons.calendarLabel')}
      data-testid="jalali-calendar"
      className="mt-1.5 rounded-control border border-border bg-card p-2 shadow-sm"
      onKeyDownCapture={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) {
          return;
        }
        // Capture + stopPropagation: the sheet listens for Escape on `window`, and closing
        // the picker must not also close the form the merchant is filling in.
        event.stopPropagation();
        event.preventDefault();
        onClose();
      }}
    >
      <div className="flex items-center justify-between gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-9"
          aria-label={t('merchant.coupons.prevMonth')}
          onClick={() => setVisible((current) => shiftJalaliMonth(current, -1))}
        >
          {/* One physical glyph flipped by `rtl:` (pagination convention): «previous» is the
              arrow that points at the start of the line, right in `fa`. */}
          <ChevronLeft className="size-4 rtl:rotate-180" strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <p className="tabular-nums text-caption font-medium text-foreground" data-testid="jalali-calendar-title">
          {jalaliMonthTitle(visible.jy, visible.jm, language)}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-9"
          aria-label={t('merchant.coupons.nextMonth')}
          onClick={() => setVisible((current) => shiftJalaliMonth(current, 1))}
        >
          <ChevronRight className="size-4 rtl:rotate-180" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>

      <div className="mt-1 grid grid-cols-7 gap-0.5" aria-hidden="true">
        {PERSIAN_WEEKDAY_LETTERS.map((letter) => (
          <span
            key={letter}
            className="py-1 text-center text-caption leading-none text-muted-foreground"
          >
            {letter}
          </span>
        ))}
      </div>

      <div ref={gridRef} className="grid grid-cols-7 gap-0.5">
        {Array.from({ length: blanks }, (_, index) => (
          <span key={`blank-${index}`} aria-hidden="true" />
        ))}
        {Array.from({ length: dayCount }, (_, index) => {
          const day = index + 1;
          const isSelected = selectedKey === `${visible.jy}-${visible.jm}-${day}`;
          const isToday =
            today !== null &&
            today.jy === visible.jy &&
            today.jm === visible.jm &&
            today.jd === day;
          return (
            <button
              key={day}
              type="button"
              aria-pressed={isSelected}
              aria-current={isToday ? 'date' : undefined}
              aria-label={jalaliDayLabel(visible.jy, visible.jm, day, language)}
              className={cn(
                'flex h-9 items-center justify-center rounded-control text-caption tabular-nums',
                'transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isSelected
                  ? 'bg-primary font-medium text-primary-foreground'
                  : 'text-foreground hover:bg-muted',
                !isSelected && isToday ? 'ring-1 ring-border' : '',
              )}
              onClick={() => handleSelect(day)}
            >
              {formatNumber(day, language, { useGrouping: false })}
            </button>
          );
        })}
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-border pt-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="px-2"
          onClick={() => {
            onSelect('');
            onClose();
          }}
        >
          {t('merchant.coupons.clearDate')}
        </Button>
      </div>
    </div>
  );
}
