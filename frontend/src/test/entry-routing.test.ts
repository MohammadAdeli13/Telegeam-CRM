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

  it('routes product links for every legal slug length to the product detail', () => {
    expect(parseStartParam(`shop_${'a'.repeat(33)}__p_${TOKEN_22}`)).toEqual({
      kind: 'product',
      slug: 'a'.repeat(33),
      productToken: TOKEN_22,
    });
    expect(parseStartParam(`shop_${'a'.repeat(40)}__p_${TOKEN_22}`)).toEqual({
      kind: 'product',
      slug: 'a'.repeat(40),
      productToken: TOKEN_22,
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

  it('composes the product deep link from API-provided parts within the 512-char startapp budget', () => {
    const link = buildProductMiniAppLink('noor-gallery', TOKEN_22);

    expect(link).toBe(
      `https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_noor-gallery__p_${TOKEN_22}`,
    );

    // The longest legal slug (40) is the worst case the backend can produce (ADR-0003 §8):
    // 5 + 40 + 4 + 22 = 71 characters, far inside the 512-character Mini App limit.
    const slug40 = 'a'.repeat(40);
    const startApp = startAppOf(buildProductMiniAppLink(slug40, TOKEN_22));
    expect(startApp).toBe(`shop_${slug40}__p_${TOKEN_22}`);
    expect(startApp.length).toBe(71);
    expect(startApp.length).toBeLessThanOrEqual(512);
  });

  /**
   * ADR-0003 §8 (amendment A1): the Mini App `startapp` budget is 512 characters, so a 40-character
   * slug yields a 71-character payload — legal and untruncated. The client composer needs no budget
   * of its own; the backend owns the single bound (this test pins that the worst case stays sane).
   */
  it('keeps the worst-case product payload far inside the 512-character limit', () => {
    const startApp = startAppOf(buildProductMiniAppLink('a'.repeat(40), TOKEN_22));
    expect(startApp.length).toBe(71);
    expect(startApp.length).toBeLessThanOrEqual(512);
  });
});
