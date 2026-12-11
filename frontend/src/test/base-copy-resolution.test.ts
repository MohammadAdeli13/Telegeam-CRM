import { describe, expect, it } from 'vitest';
import fa from '@/locales/fa.json';
import en from '@/locales/en.json';
import i18n from '@/shared/lib/i18n';

/**
 * The wave's copy is code-split (`shared/lib/i18n-v030c.ts`) so the entry bundle stays under
 * its 130,000 B ceiling, which means a surface that never loads the wave's chunk sees only the
 * base bundle. Every error code that a *pre-existing* surface can render must therefore live in
 * the base bundle: `StorefrontOrderDetailPage` maps `problemMessage(err, t)` and the storefront
 * backend answers a missing order with `order_not_found`, so if that key were pushed to the lazy
 * chunk a buyer would read the literal string "errors.order_not_found".
 *
 * This file imports `@/shared/lib/i18n` and nothing from the wave — the assertion is about what a
 * base-only surface actually resolves, not about the merged tree the parity tests check.
 */
const BASE_ONLY_ERROR_CODES = ['order_not_found', 'invalid_date_range'] as const;

const isPersian = (value: string) => /[\u0600-\u06FF]/.test(value);
const isEnglish = (value: string) => /[A-Za-z]/.test(value) && !/[\u0600-\u06FF]/.test(value);

describe('error copy reachable without the wave chunk', () => {
  it.each(BASE_ONLY_ERROR_CODES)('%s ships in both base locale files', (code) => {
    expect(fa.errors).toHaveProperty(code);
    expect(en.errors).toHaveProperty(code);
  });

  it('the base i18n instance resolves order_not_found in both languages', async () => {
    await i18n.changeLanguage('fa');
    const persian = i18n.t('errors.order_not_found');
    expect(persian).not.toBe('errors.order_not_found');
    expect(isPersian(persian)).toBe(true);

    await i18n.changeLanguage('en');
    const english = i18n.t('errors.order_not_found');
    expect(english).not.toBe('errors.order_not_found');
    expect(isEnglish(english)).toBe(true);
  });

  it('the base i18n instance resolves invalid_date_range in both languages', async () => {
    await i18n.changeLanguage('fa');
    expect(isPersian(i18n.t('errors.invalid_date_range'))).toBe(true);
    await i18n.changeLanguage('en');
    expect(isEnglish(i18n.t('errors.invalid_date_range'))).toBe(true);
  });
});
