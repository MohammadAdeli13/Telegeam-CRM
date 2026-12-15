/**
 * Wave-1 contract §1.2 — the backend refuses a discount code that contains ANY Unicode
 * whitespace (`char.IsWhiteSpace` in `CouponRequestRules.ContainsWhitespace`). JavaScript's
 * `\s` misses U+0085 (NEL), so the merchant form and the buyer cart box must not each carry
 * their own approximation: both call this predicate so the inline error and the 422 can never
 * disagree. Keep this set in sync with the .NET side (char.IsWhiteSpace):
 *   U+0009..U+000D, U+0020, U+0085, U+00A0, U+1680, U+2000..U+200A, U+2028, U+2029,
 *   U+202F, U+205F, U+3000
 * U+200B (zero-width space) is NOT whitespace in .NET either, so it is allowed here.
 */
// The class spells out the .NET set, including the C0 controls, on purpose; the generic
// `\s` shorthands cannot express U+0085 and would silently drift from the server.
// eslint-disable-next-line no-control-regex
const COUPON_WHITESPACE = /[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;

// Same class, global, for the normaliser below. `replaceAll` needs the `g` flag and would
// leave the first match behind without it.
// eslint-disable-next-line no-control-regex
const COUPON_WHITESPACE_ALL = /[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/gu;

export function couponCodeHasWhitespace(code: string): boolean {
  return COUPON_WHITESPACE.test(code);
}

/**
 * v0.4.0 QA-sweep 6.x — a discount code can never carry whitespace, so the input strips it
 * as it is typed or pasted instead of letting the field accept a value the API will 422.
 * "now ruz25" becomes "nowruz25"; a leading/trailing space disappears the same way.
 * The predicate above stays the single source of the character class, and remains in place
 * as the backstop for values that arrive from anywhere else (seeded form state, paste of a
 * non-composing input).
 */
export function normalizeCouponCode(code: string): string {
  return code.replace(COUPON_WHITESPACE_ALL, '');
}
