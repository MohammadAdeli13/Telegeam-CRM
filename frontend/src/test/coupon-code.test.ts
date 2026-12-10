import { describe, expect, it } from 'vitest';
import { couponCodeHasWhitespace } from '@/shared/lib/coupon-code';

/**
 * Contract §1.2 — the inline guards must agree with the backend (`char.IsWhiteSpace`,
 * `CouponRequestRules.ContainsWhitespace`) on the exact Unicode set. The regression this
 * pins: U+0085 (NEL) is whitespace in .NET but NOT matched by JavaScript's `\s`.
 */
const NET_WHITESPACE = [
  '\u0009', '\u000a', '\u000b', '\u000c', '\u000d', '\u0020', '\u0085', '\u00a0', '\u1680',
  ...Array.from({ length: 11 }, (_, index) => String.fromCharCode(0x2000 + index)),
  '\u2028', '\u2029', '\u202f', '\u205f', '\u3000',
];

describe('couponCodeHasWhitespace — parity with dotnet char.IsWhiteSpace', () => {
  it.each(NET_WHITESPACE.map((char) => [`U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`, char]))(
    'rejects %s (inner, leading and trailing)',
    (_label, char) => {
      expect(couponCodeHasWhitespace(`A${char}B`)).toBe(true);
      expect(couponCodeHasWhitespace(`${char}SAVE10`)).toBe(true);
      expect(couponCodeHasWhitespace(`SAVE10${char}`)).toBe(true);
    },
  );

  it('keeps ordinary codes and the zero-width space valid', () => {
    expect(couponCodeHasWhitespace('Save10')).toBe(false);
    expect(couponCodeHasWhitespace('save10')).toBe(false);
    expect(couponCodeHasWhitespace('A\u200bB')).toBe(false);
    expect(couponCodeHasWhitespace('')).toBe(false);
  });

  it('rejects the legacy production row shape "T 66 T"', () => {
    expect(couponCodeHasWhitespace('T 66 T')).toBe(true);
    expect(couponCodeHasWhitespace(' T 66 T ')).toBe(true);
  });
});
