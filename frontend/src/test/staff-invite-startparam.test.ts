import { describe, expect, it } from 'vitest';
import { parseStartParam } from '@/shared/lib/telegram';

/**
 * v0.8.0 §5.3 — the invitation grammar, and the proof that it did not disturb
 * the v0.7.1 fixtures (a bare slug, a shop+product link, and an unrecognised
 * string that must still yield `{ kind: 'merchant' }`, which is the catch-all).
 */
const TOKEN_43 = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abCDE';
const TOKEN_22 = 'AbCdEfGhIjKlMnOpQrStUv';

describe('invitation start param (v0.8.0 §5.3)', () => {
  it('F1 — `inv_` + 43 base64url characters is an invitation carrying the token verbatim', () => {
    expect(TOKEN_43).toHaveLength(43);
    expect(parseStartParam(`inv_${TOKEN_43}`)).toEqual({
      kind: 'invitation',
      token: TOKEN_43,
    });
  });

  it('F2 — no startapp payload still resolves to the merchant panel', () => {
    expect(parseStartParam(null)).toEqual({ kind: 'merchant' });
    expect(parseStartParam('')).toEqual({ kind: 'merchant' });
    expect(parseStartParam('   ')).toEqual({ kind: 'merchant' });
  });

  it('F3 — unknown prefix and wrong token length fall through to the merchant catch-all without throwing', () => {
    expect(parseStartParam('legacy_payload')).toEqual({ kind: 'merchant' });
    expect(parseStartParam('inv_abc')).toEqual({ kind: 'merchant' });
    expect(parseStartParam('inv_')).toEqual({ kind: 'merchant' });
    expect(parseStartParam(`inv_${'a'.repeat(44)}`)).toEqual({ kind: 'merchant' });
    expect(parseStartParam(`inv_${'a'.repeat(42)}`)).toEqual({ kind: 'merchant' });
    expect(parseStartParam(`invo_${TOKEN_43}`)).toEqual({ kind: 'merchant' });
    expect(parseStartParam(`invitations_${TOKEN_43}`)).toEqual({ kind: 'merchant' });
  });

  it('F4 — a trailing separator makes the payload 44 characters and therefore not an invitation', () => {
    expect(parseStartParam(`inv_${TOKEN_43}_`)).toEqual({ kind: 'merchant' });
  });

  it('F4 — the leading and trailing whitespace is normalized exactly once and the token case survives', () => {
    // `parseStartParam` trims the raw payload once (Telegram never pads it, but a
    // hand-copied link can). The invitation prefix is case-sensitive and the token
    // is returned byte-for-byte: a lower-cased token is a different capability.
    expect(parseStartParam(`  inv_${TOKEN_43}  `)).toEqual({ kind: 'invitation', token: TOKEN_43 });
    expect(parseStartParam(` inv_${TOKEN_43}`)).toEqual({ kind: 'invitation', token: TOKEN_43 });
    expect(parseStartParam(`INV_${TOKEN_43}`)).toEqual({ kind: 'merchant' });
    expect(parseStartParam(`inv_${TOKEN_43.toLowerCase()}`)).toEqual({
      kind: 'invitation',
      token: TOKEN_43.toLowerCase(),
    });
  });

  it('regression — the v0.7.1 fixtures parse exactly as before', () => {
    expect(parseStartParam('shop_noor-gallery')).toEqual({
      kind: 'storefront',
      slug: 'noor-gallery',
    });
    expect(parseStartParam('SHOP_My-Shop')).toEqual({ kind: 'storefront', slug: 'my-shop' });
    expect(parseStartParam(`shop_noor-gallery__p_${TOKEN_22}`)).toEqual({
      kind: 'product',
      slug: 'noor-gallery',
      productToken: TOKEN_22,
    });
    expect(parseStartParam('shop_ab')).toEqual({ kind: 'merchant' });
    expect(parseStartParam(`shop_${'a'.repeat(41)}`)).toEqual({ kind: 'merchant' });
  });

  it('an invitation payload can never be read as a shop link, and vice versa', () => {
    expect(parseStartParam(`inv_${TOKEN_43}`).kind).toBe('invitation');
    expect(parseStartParam('inv_noor-gallery').kind).toBe('merchant');
    expect(parseStartParam(`shop_inv-${TOKEN_43}`).kind).toBe('merchant');
  });
});
