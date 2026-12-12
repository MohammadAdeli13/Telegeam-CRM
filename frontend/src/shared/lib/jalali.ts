import { formatNumber, toLatinDigits } from '@/shared/lib/format';

/**
 * v0.5.0 item 7 — dependency-free Jalali ⇄ Gregorian mapping.
 *
 * The coupon sheet shows a Jalali date in Persian mode and must still send the
 * Gregorian `yyyy-mm-dd` the API stores. Rather than embedding a 30 KB calendar
 * package (ADR-0018 forbids it) or a hand-maintained leap table (which drifts),
 * this module asks the runtime's own Persian calendar (`Intl` with
 * `-u-ca-persian`) where a Jalali year starts and validates every triple by
 * round-tripping it back through that same calendar. A month/day that the
 * calendar does not have (e.g. 1404/12/30 — 1404 is a common year) fails the
 * round trip and is rejected instead of silently rolling into the next month.
 *
 * Every date here is handled in UTC on purpose: the field is a calendar day, not
 * an instant, so no local offset may shift the day across a DST boundary.
 */

export interface JalaliDate {
  jy: number;
  jm: number;
  jd: number;
}

export interface GregorianDate {
  gy: number;
  gm: number;
  gd: number;
}

const DAY_MS = 86_400_000;

/** `en-US` keeps the calendar's own numerals ASCII, so one parser covers every ICU. */
const PERSIAN_CALENDAR = new Intl.DateTimeFormat('en-US-u-ca-persian', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  timeZone: 'UTC',
});

function jalaliKey(date: JalaliDate): number {
  return date.jy * 10_000 + date.jm * 100 + date.jd;
}

function numericPart(value: string): number {
  return Number(value.replace(/\D/g, ''));
}

/**
 * Whether this runtime actually has Persian calendar data.
 *
 * `new Intl.DateTimeFormat('en-US-u-ca-persian')` never throws on an ICU build
 * without that calendar — it silently falls back to Gregorian, which would make
 * every conversion fail and leave the merchant with a field that rejects every
 * date. Probing one known day once at load lets the sheet fall back to the native
 * Gregorian picker instead; the probe is 2025-03-20, the leap day 1403/12/30.
 */
export const JALALI_CALENDAR_SUPPORTED: boolean = (() => {
  try {
    const year = PERSIAN_CALENDAR.formatToParts(new Date(Date.UTC(2025, 2, 20))).find(
      (part) => part.type === 'year',
    );
    return numericPart(year?.value ?? '') === 1403;
  } catch {
    return false;
  }
})();

function jalaliOfUtcDate(date: Date): JalaliDate | null {
  let jy = 0;
  let jm = 0;
  let jd = 0;
  for (const part of PERSIAN_CALENDAR.formatToParts(date)) {
    if (part.type === 'year') {
      jy = numericPart(part.value);
    } else if (part.type === 'month') {
      jm = numericPart(part.value);
    } else if (part.type === 'day') {
      jd = numericPart(part.value);
    }
  }
  return jy > 0 && jm > 0 && jd > 0 ? { jy, jm, jd } : null;
}

/**
 * The UTC day number on which `jy` starts. 1 Farvardin always falls inside
 * `[Jan 1, May 1]` of `jy + 621`, and Jalali keys increase monotonically with
 * the day number, so a bisection over that window finds it in ≤ 8 probes.
 */
function farvardinFirstDay(jy: number): number {
  let lo = Math.floor(Date.UTC(jy + 621, 0, 1) / DAY_MS);
  let hi = Math.floor(Date.UTC(jy + 621, 4, 1) / DAY_MS);
  const target = jalaliKey({ jy, jm: 1, jd: 1 });
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const probe = jalaliOfUtcDate(new Date(mid * DAY_MS));
    if (probe && jalaliKey(probe) >= target) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

/** Days from 1 Farvardin to the first day of `jm` (months 1–6 hold 31, 7–11 hold 30). */
function daysBeforeMonth(jm: number): number {
  return jm <= 7 ? (jm - 1) * 31 : (jm - 1) * 30 + 6;
}

/** Jalali triple → Gregorian triple, or `null` when the calendar has no such day. */
export function jalaliToGregorian(date: JalaliDate): GregorianDate | null {
  const { jy, jm, jd } = date;
  if (!Number.isInteger(jy) || !Number.isInteger(jm) || !Number.isInteger(jd)) {
    return null;
  }
  if (jy < 1200 || jy > 1600 || jm < 1 || jm > 12 || jd < 1 || jd > 31) {
    return null;
  }
  const dayNumber = farvardinFirstDay(jy) + daysBeforeMonth(jm) + jd - 1;
  const resolved = new Date(dayNumber * DAY_MS);
  const roundTrip = jalaliOfUtcDate(resolved);
  // The only authority on month length (29 vs 30 Esfand) is the calendar itself.
  if (!roundTrip || jalaliKey(roundTrip) !== jalaliKey(date)) {
    return null;
  }
  return {
    gy: resolved.getUTCFullYear(),
    gm: resolved.getUTCMonth() + 1,
    gd: resolved.getUTCDate(),
  };
}

/** Gregorian triple → Jalali triple, or `null` when the Gregorian day does not exist. */
export function gregorianToJalali(gy: number, gm: number, gd: number): JalaliDate | null {
  const resolved = new Date(Date.UTC(gy, gm - 1, gd));
  if (
    resolved.getUTCFullYear() !== gy ||
    resolved.getUTCMonth() !== gm - 1 ||
    resolved.getUTCDate() !== gd
  ) {
    return null;
  }
  return jalaliOfUtcDate(resolved);
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** Jalali triple → the `yyyy-mm-dd` the API stores. */
export function jalaliToIsoDate(date: JalaliDate): string | null {
  const gregorian = jalaliToGregorian(date);
  if (!gregorian) {
    return null;
  }
  return `${pad(gregorian.gy, 4)}-${pad(gregorian.gm, 2)}-${pad(gregorian.gd, 2)}`;
}

/** `yyyy-mm-dd` → Jalali triple, or `null` for anything else. */
export function isoDateToJalali(iso: string): JalaliDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) {
    return null;
  }
  return gregorianToJalali(Number(match[1]), Number(match[2]), Number(match[3]));
}

const JALALI_INPUT = /^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/;

/**
 * Parses what a Persian merchant types — `۱۴۰۵/۰۹/۲۱`, `1405-9-21`, `1405.09.21` —
 * into a Jalali triple. Persian and Arabic-Indic digits are normalised first;
 * anything the calendar cannot resolve is rejected.
 */
export function parseJalaliDateInput(raw: string): JalaliDate | null {
  const normalised = toLatinDigits(raw).trim().replace(/\u066b/g, '.');
  const match = JALALI_INPUT.exec(normalised);
  if (!match) {
    return null;
  }
  const candidate: JalaliDate = {
    jy: Number(match[1]),
    jm: Number(match[2]),
    jd: Number(match[3]),
  };
  return jalaliToGregorian(candidate) ? candidate : null;
}

/** The Jalali triple as the field displays it — Persian digits in `fa`, ASCII in `en`. */
export function formatJalaliDateInput(date: JalaliDate, language: string): string {
  const part = (value: number, width: number) =>
    formatNumber(value, language, { minimumIntegerDigits: width, useGrouping: false });
  return `${part(date.jy, 4)}/${part(date.jm, 2)}/${part(date.jd, 2)}`;
}

/** `yyyy-mm-dd` → the text the Jalali field shows; an empty value stays empty. */
export function isoDateToJalaliInput(iso: string, language: string): string {
  const jalali = isoDateToJalali(iso);
  return jalali ? formatJalaliDateInput(jalali, language) : '';
}
