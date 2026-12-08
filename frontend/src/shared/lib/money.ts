import type { InputHTMLAttributes } from 'react';
import { toLatinDigits } from '@/shared/lib/format';

/**
 * v0.3.0-b3 F8 — money parsing/formatting primitives.
 *
 * These live outside `shared/ui` because they are pure functions (no React
 * component), which keeps `money-input.tsx` exporting a single component and the
 * react-refresh lint rule quiet. `MoneyInput` is the only consumer.
 */

export interface MoneyInputProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    'value' | 'defaultValue' | 'onChange' | 'type' | 'inputMode' | 'dir' | 'max' | 'min'
  > {
  /** Raw numeric string, e.g. `"1250000"` or `"49.50"`. */
  value: string;
  /** Emits the RAW (ungrouped, Latin) numeric string. */
  onChange: (raw: string) => void;
  /** Wire currency code (`IRT`/`IRR`/`USD`/`EUR`, or anything else). */
  currency: string;
  /** Upper bound for the amount; a larger value is clamped to the cap. */
  max?: number;
}

/** The Arabic decimal separator (U+066B) a Persian keyboard can produce. */
const DECIMAL_SEPARATOR = '\u066B';
/** Grouping characters the field accepts but never stores: `,` `٬` `،` and thin spaces. */
const GROUP_SEPARATOR = /[,\u066C\u060C\u066B\u00A0\u2009]/g;

/** Decimals are a property of the currency, not of the field. */
export function moneyAllowsDecimals(currency: string): boolean {
  const code = (currency || 'IRT').toUpperCase();
  return code === 'USD' || code === 'EUR';
}

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

/**
 * Everything the user typed, reduced to the raw value: Latin digits, at most one
 * `.` and at most two fraction digits when the currency allows decimals.
 */
export function normalizeMoneyRaw(text: string, allowDecimal: boolean): string {
  const withoutGrouping = toLatinDigits(text).replace(GROUP_SEPARATOR, (char) =>
    char === DECIMAL_SEPARATOR ? '.' : '',
  );
  let integer = '';
  let fraction = '';
  let seenDecimal = false;
  for (const char of withoutGrouping) {
    if (isDigit(char)) {
      if (seenDecimal) {
        if (fraction.length < 2) {
          fraction += char;
        }
      } else {
        integer += char;
      }
      continue;
    }
    if (allowDecimal && !seenDecimal && char === '.') {
      seenDecimal = true;
    }
  }
  // `007` is `7`; a lone `0` stays `0` so «0» remains enterable.
  const trimmed = integer.replace(/^0+(?=\d)/, '');
  if (!trimmed && !seenDecimal) {
    return fraction ? fraction : '';
  }
  return `${trimmed || '0'}${seenDecimal ? `.${fraction}` : ''}`;
}

/** The grouped display form of a raw value (`"1250000"` → `"1,250,000"`). */
export function groupMoneyValue(raw: string): string {
  if (!raw) {
    return '';
  }
  const [integerPart = '', fractionPart] = raw.split('.');
  const digits = integerPart.replace(/\D/g, '');
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fractionPart === undefined ? grouped : `${grouped}.${fractionPart}`;
}
