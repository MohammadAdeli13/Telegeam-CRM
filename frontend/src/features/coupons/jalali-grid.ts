import { formatNumber } from '@/shared/lib/format';
import { gregorianToJalali, jalaliToGregorian, type JalaliDate } from '@/shared/lib/jalali';

/**
 * v0.4.0 QA-sweep 6.2 — the month-grid maths for the Jalali date picker.
 *
 * `shared/lib/jalali.ts` owns the calendar conversion (Intl `-u-ca-persian`, UTC-only,
 * round-trip validated) and stays untouched; this module only turns a Jalali
 * year/month into what a grid needs: how many days it has, which weekday its first day
 * falls on (Saturday-first week) and how to step a month. Everything here is a pure
 * function of its arguments, so the picker has no state of its own beyond the visible
 * month.
 *
 * No date library and no dependency: the month length comes from the same round-trip
 * probe the parser uses, which is the only authority on 29 vs 30 Esfand.
 */

/** Farvardin … Esfand. Fixed names — an ICU long month name is not guaranteed on every build. */
export const JALALI_MONTH_NAMES = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
] as const;

/** Saturday-first week, the order the Persian calendar is read in. */
export const PERSIAN_WEEKDAY_LETTERS = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'] as const;

/** How many days `jm` of `jy` has: 31, 30, or 29 (Esfand in a common year). */
export function daysInJalaliMonth(jy: number, jm: number): number {
  for (const candidate of [31, 30, 29]) {
    if (jalaliToGregorian({ jy, jm, jd: candidate })) {
      return candidate;
    }
  }
  return 0;
}

/**
 * Empty cells before day 1 in a Saturday-first week: 0 for 1 Farvardin on a Saturday,
 * 6 when it falls on a Friday.
 */
export function jalaliMonthGridStart(jy: number, jm: number): number {
  const first = jalaliToGregorian({ jy, jm, jd: 1 });
  if (!first) {
    return 0;
  }
  // `getUTCDay` is Sunday-based; +1 rotates it so Saturday (6) becomes 0.
  return (new Date(Date.UTC(first.gy, first.gm - 1, first.gd)).getUTCDay() + 1) % 7;
}

/** Steps a Jalali month by `delta`, carrying the year at either edge. */
export function shiftJalaliMonth({ jy, jm }: Pick<JalaliDate, 'jy' | 'jm'>, delta: number): {
  jy: number;
  jm: number;
} {
  const zeroBased = jy * 12 + (jm - 1) + delta;
  return { jy: Math.floor(zeroBased / 12), jm: (zeroBased % 12 + 12) % 12 + 1 };
}

/** «مهر ۱۴۰۵» — the grid header. Digits follow the active language, the month never does. */
export function jalaliMonthTitle(jy: number, jm: number, language: string): string {
  const name = JALALI_MONTH_NAMES[jm - 1] ?? '';
  return `${name} ${formatNumber(jy, language, { useGrouping: false })}`;
}

/** «۲۱ مهر ۱۴۰۵» — what a day cell announces to a screen reader. */
export function jalaliDayLabel(jy: number, jm: number, jd: number, language: string): string {
  const name = JALALI_MONTH_NAMES[jm - 1] ?? '';
  return `${formatNumber(jd, language, { useGrouping: false })} ${name} ${formatNumber(jy, language, {
    useGrouping: false,
  })}`;
}

/**
 * The month the picker opens on when the field is empty: today, read in the device's own
 * zone. This never reaches the API — it only chooses the first visible grid.
 */
export function todayJalali(): JalaliDate | null {
  const now = new Date();
  return gregorianToJalali(now.getFullYear(), now.getMonth() + 1, now.getDate());
}
