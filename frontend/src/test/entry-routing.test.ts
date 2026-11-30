import { afterEach, describe, expect, it } from 'vitest';
import { parseStartParam, readStartParam } from '@/shared/lib/telegram';
import {
  buildOpenInTelegramUrl,
  buildProductMiniAppLink,
  readShopSlugFromPath,
  TMA_BOT_SHOP_URL,
} from '@/app/tma-entry';

const TOKEN_22 = 'AbCdEfGhIjKlMnOpQrStUv';

function startAppOf(link: string): string {
  const marker = '?startapp=';
  const index = link.indexOf(marker);
  if (index < 0) {
    throw new Error(`No startapp payload in '${link}'`);
  }
  return link.slice(index + marker.length);
}

describe('Telegram entry routing (ADR-0003 §3.2)', () => {
  afterEach(() => {
    delete window.Telegram;
    window.history.replaceState({}, '', '/');
  });

  it('routes an absent or unparseable start param to the merchant panel', () => {
    expect(parseStartParam(null)).toEqual({ kind: 'merchant' });
    expect(parseStartParam('')).toEqual({ kind: 'merchant' });
    expect(parseStartParam('   ')).toEqual({ kind: 'merchant' });
    expect(parseStartParam('legacy_payload')).toEqual({ kind: 'merchant' });
    expect(parseStartParam('shop_ab')).toEqual({ kind: 'merchant' });
    expect(parseStartParam(`shop_${'a'.repeat(41)}`)).toEqual({ kind: 'merchant' });
    expect(parseStartParam(`shop_noor-gallery__p_${TOKEN_22}x`)).toEqual({ kind: 'merchant' });
  });

  it('routes shop_{slug} to the storefront and lower-cases the slug', () => {
    expect(parseStartParam('shop_noor-gallery')).toEqual({
      kind: 'storefront',
      slug: 'noor-gallery',
    });
    expect(parseStartParam('SHOP_My-Shop')).toEqual({ kind: 'storefront', slug: 'my-shop' });
  });

  it('routes shop_{slug}__p_{22-char token} to product detail', () => {
    expect(parseStartParam(`shop_noor-gallery__p_${TOKEN_22}`)).toEqual({
      kind: 'product',
      slug: 'noor-gallery',
      productToken: TOKEN_22,
    });
  });

  it('flattens product links whose slug exceeds the 64-char budget', () => {
    expect(parseStartParam(`shop_${'a'.repeat(33)}__p_${TOKEN_22}`)).toEqual({
      kind: 'storefront',
      slug: 'a'.repeat(33),
    });
    expect(parseStartParam(`shop_${'a'.repeat(40)}__p_${TOKEN_22}`)).toEqual({
      kind: 'storefront',
      slug: 'a'.repeat(40),
    });
  });

  it('reads start_param with initDataUnsafe > tgWebAppStartParam > ?startapp precedence', () => {
    window.history.replaceState({}, '', '/?startapp=shop_from-url');
    expect(readStartParam()).toBe('shop_from-url');

    window.Telegram = { WebApp: { initData: 'x', initDataUnsafe: { start_param: 'shop_from-unsafe' } } };
    expect(readStartParam()).toBe('shop_from-unsafe');
  });
});

describe('browser fallback entry (ADR-0003 §3.8)', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('builds the frozen bot Mini App address, with shop context only when known', () => {
    expect(TMA_BOT_SHOP_URL).toBe('https://t.me/Tlgrm_CRM_bot/SHOP');
    expect(buildOpenInTelegramUrl(null)).toBe('https://t.me/Tlgrm_CRM_bot/SHOP');
    expect(buildOpenInTelegramUrl('noor-gallery')).toBe(
      'https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_noor-gallery',
    );
  });

  it('extracts a normalised shop slug from an old-style web path only', () => {
    expect(readShopSlugFromPath('/s/noor-gallery')).toBe('noor-gallery');
    expect(readShopSlugFromPath('/s/Noor-Gallery/products/abc')).toBe('noor-gallery');
    expect(readShopSlugFromPath('/s/noor-gallery/')).toBe('noor-gallery');
    expect(readShopSlugFromPath('/merchant')).toBeNull();
    expect(readShopSlugFromPath('/s/ab')).toBeNull();
    expect(readShopSlugFromPath('/s/noor-gallery-extra-long-slug-name-here-123')).toBeNull();
  });

  it('composes the product deep link from API-provided parts within the 64-char budget', () => {
    const link = buildProductMiniAppLink('noor-gallery', TOKEN_22);

    expect(link).toBe(
      `https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_noor-gallery__p_${TOKEN_22}`,
    );

    // Longest slug the backend will ever produce a product link for (ADR-0003 §3.3).
    const slug32 = 'a'.repeat(32);
    const startApp = startAppOf(buildProductMiniAppLink(slug32, TOKEN_22));
    expect(startApp).toBe(`shop_${slug32}__p_${TOKEN_22}`);
    expect(startApp.length).toBe(63);
    expect(startApp.length).toBeLessThanOrEqual(64);
  });

  /**
   * Known defect (QA-5.9): the client-side composer applies no 64-character budget, so a shop slug
   * longer than 32 characters produces a payload Telegram truncates. The backend correctly answers
   * `miniAppProductUrl: null` for those slugs; `Merchant.ProductDto` does not expose that field
   * (ADR-0003 D-T8), so the merchant UI must compose the link itself and cannot know the limit.
   * Marked `fails` so the suite stays green while the defect is tracked; when it is fixed this test
   * will report "expected to fail but passed" and must be flipped.
   */
  it.fails('does not compose an over-budget product payload for a 40-char slug', () => {
    const startApp = startAppOf(buildProductMiniAppLink('a'.repeat(40), TOKEN_22));
    expect(startApp.length).toBeLessThanOrEqual(64);
  });
});
