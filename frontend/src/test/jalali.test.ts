import { describe, expect, it } from 'vitest';
import {
  formatJalaliDateInput,
  gregorianToJalali,
  isoDateToJalali,
  isoDateToJalaliInput,
  JALALI_CALENDAR_SUPPORTED,
  jalaliToGregorian,
  jalaliToIsoDate,
  parseJalaliDateInput,
} from '@/shared/lib/jalali';
import { buildCreateCouponPayload, emptyCouponForm } from '@/features/merchant/coupons-api';

/**
 * v0.5.0 item 7 — the coupon sheet's Jalali field.
 *
 * The mapping is derived from the runtime's own Persian calendar, so these
 * expectations are calendar facts, not implementation echoes:
 *   1403 is a leap year (Esfand has 30 days), 1404 is a common year (29),
 *   and 2026-12-12 is 1405/09/21 — the date this wave was written on.
 */
describe('jalali helper (dependency-free Intl mapping)', () => {
  it('maps a leap-year month end both ways (1403/12/30 ⇄ 2025-03-20)', () => {
    expect(jalaliToGregorian({ jy: 1403, jm: 12, jd: 30 })).toEqual({
      gy: 2025,
      gm: 3,
      gd: 20,
    });
    expect(gregorianToJalali(2025, 3, 20)).toEqual({ jy: 1403, jm: 12, jd: 30 });
    expect(jalaliToIsoDate({ jy: 1403, jm: 12, jd: 30 })).toBe('2025-03-20');
    expect(isoDateToJalali('2025-03-20')).toEqual({ jy: 1403, jm: 12, jd: 30 });
  });

  it('maps 1405/01/01 and 1405/09/21 to their Gregorian days', () => {
    expect(jalaliToIsoDate({ jy: 1405, jm: 1, jd: 1 })).toBe('2026-03-21');
    expect(jalaliToIsoDate({ jy: 1405, jm: 9, jd: 21 })).toBe('2026-12-12');
    expect(isoDateToJalali('2026-12-12')).toEqual({ jy: 1405, jm: 9, jd: 21 });
    expect(gregorianToJalali(2026, 3, 20)).toEqual({ jy: 1404, jm: 12, jd: 29 });
  });

  it('handles month ends on both sides of a 31-day month', () => {
    // Months 1–6 have 31 days: 1405/06/31 is the last day of Shahrivar.
    expect(jalaliToIsoDate({ jy: 1405, jm: 6, jd: 31 })).toBe('2026-09-22');
    expect(isoDateToJalali('2026-09-22')).toEqual({ jy: 1405, jm: 6, jd: 31 });
    expect(jalaliToIsoDate({ jy: 1405, jm: 7, jd: 1 })).toBe('2026-09-23');
    // Months 7–11 have 30 days: Mehr's 31st does not exist.
    expect(parseJalaliDateInput('1405/07/31')).toBeNull();
    // Esfand: 30 days only in a leap year.
    expect(parseJalaliDateInput('1403/12/30')).toEqual({ jy: 1403, jm: 12, jd: 30 });
    expect(parseJalaliDateInput('1404/12/30')).toBeNull();
    expect(parseJalaliDateInput('1404/12/29')).toEqual({ jy: 1404, jm: 12, jd: 29 });
  });

  it('rejects impossible or malformed input instead of rolling it over', () => {
    for (const bad of [
      '',
      '   ',
      '1405',
      '1405/09',
      '1405/09/21/',
      '1405/13/01',
      '1405/00/10',
      '1405/09/00',
      '1405/09/32',
      '999/09/21',
      '9999/09/21',
      '1405/9/21x',
      '٢٠٢٦/٠٩/٢١',
    ]) {
      expect(parseJalaliDateInput(bad), bad).toBeNull();
    }
    expect(jalaliToGregorian({ jy: 1405, jm: 13, jd: 1 })).toBeNull();
    expect(jalaliToGregorian({ jy: 1405.5, jm: 1, jd: 1 })).toBeNull();
    expect(gregorianToJalali(2026, 2, 30)).toBeNull();
    expect(isoDateToJalali('not-a-date')).toBeNull();
    expect(isoDateToJalali('2026-12-12T00:00:00Z')).toBeNull();
  });

  it('accepts Persian digits and every separator the field allows', () => {
    expect(parseJalaliDateInput('۱۴۰۵/۰۹/۲۱')).toEqual({ jy: 1405, jm: 9, jd: 21 });
    expect(parseJalaliDateInput('۱۴۰۵-۹-۲۱')).toEqual({ jy: 1405, jm: 9, jd: 21 });
    expect(parseJalaliDateInput(' 1405.09.21 ')).toEqual({ jy: 1405, jm: 9, jd: 21 });
    // Arabic-Indic digits are normalised too (shared `toLatinDigits`).
    expect(parseJalaliDateInput('١٤٠٥/٠٩/٢١')).toEqual({ jy: 1405, jm: 9, jd: 21 });
  });

  it('formats the field text with Persian digits in fa and ASCII in en', () => {
    const date = { jy: 1405, jm: 9, jd: 21 };
    expect(formatJalaliDateInput(date, 'fa')).toBe('۱۴۰۵/۰۹/۲۱');
    expect(formatJalaliDateInput(date, 'en')).toBe('1405/09/21');
    expect(isoDateToJalaliInput('2026-12-12', 'fa')).toBe('۱۴۰۵/۰۹/۲۱');
    expect(isoDateToJalaliInput('2026-12-12', 'en')).toBe('1405/09/21');
    // An unset date renders as an empty field, never as an invalid one.
    expect(isoDateToJalaliInput('', 'fa')).toBe('');
  });

  it('sends the Gregorian ISO day the API stores (empty stays unset)', () => {
    const iso = jalaliToIsoDate({ jy: 1405, jm: 9, jd: 21 });
    expect(iso).toBe('2026-12-12');

    const payload = buildCreateCouponPayload({
      ...emptyCouponForm(),
      code: 'NOWRUZ',
      type: 'percent',
      value: '10',
      startsAt: iso as string,
      expiresAt: '2027-03-19',
    });
    // The sheet stores the field's `yyyy-mm-dd` verbatim; the payload widens it to
    // the day's first/last instant so «expires today» stays usable all day.
    expect(payload.startsAt).toBe(new Date('2026-12-12T00:00:00').toISOString());
    expect(payload.expiresAt).toBe(new Date('2027-03-19T23:59:59.999').toISOString());
    expect(buildCreateCouponPayload(emptyCouponForm()).startsAt).toBeUndefined();
  });

  it('tells the sheet whether this runtime has Persian calendar data', () => {
    // `Intl` never throws for a missing calendar — it silently answers in Gregorian —
    // so the sheet must probe capability before swapping its date field. On this
    // runner the `persian` calendar is present, which is why the fa field tests can
    // exercise the Jalali path at all.
    expect(JALALI_CALENDAR_SUPPORTED).toBe(true);
  });
});
