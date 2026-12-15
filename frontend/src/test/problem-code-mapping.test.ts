import { describe, expect, it } from 'vitest';
import i18n from '@/shared/lib/i18n';
import { digitalProblemKey } from '@/shared/api/digital';
import { backInStockFailure } from '@/features/storefront/wishlist';
// The leaves under test live in the lazy v0.6.0 bundle, not in the eager files.
import '@/shared/lib/i18n-v060';

/**
 * ADR-0020 D3 — the copy handover COPY could not close on its own.
 *
 * Two wiring paths map a server refusal to a leaf, and both used to answer a
 * generic «خطای نامشخص» for the codes the v0.4.0 sweep started returning:
 *  - `digitalProblemKey` for the five resend outcomes of the order/buyer delivery
 *    ladder (`digital_delivery_not_found`, `digital_delivery_not_retryable`,
 *    `digital_resend_rate_limited`, `robot_blocked`, `telegram_unavailable`);
 *  - `backInStockFailure` for the two `BackInStockService` refusals
 *    (`product_in_stock`, `product_not_available`) plus the legacy 409.
 *
 * These are translation-table tests, not markup tests: they pin the code → leaf
 * mapping AND that the leaf actually resolves in the running i18n instance, which
 * is the failure mode a typo in the table would otherwise hide.
 */

const DIGITAL_CODES = [
  'digital_delivery_not_found',
  'digital_delivery_not_retryable',
  'digital_resend_rate_limited',
  'robot_blocked',
  'telegram_unavailable',
] as const;

describe('digitalProblemKey — the ADR-0020 D3 mapping', () => {
  for (const scope of ['merchant', 'buyer'] as const) {
    it(`${scope}: every resend outcome resolves to its own sentence`, () => {
      for (const code of DIGITAL_CODES) {
        const key = digitalProblemKey({ code }, scope);
        expect(key, `${scope} ${code}`).not.toBe(`${scope}.digital.errorGeneric`);
        const rendered = i18n.t(key, { lng: 'fa' });
        // A missing leaf renders as the key itself — the exact failure this guards.
        expect(rendered, `${key} is not in the bundle`).not.toBe(key);
        expect(rendered.trim().length).toBeGreaterThan(0);
      }
    });

    it(`${scope}: distinct codes keep distinct copy`, () => {
      const rendered = DIGITAL_CODES.map((code) => i18n.t(digitalProblemKey({ code }, scope), { lng: 'fa' }));
      expect(new Set(rendered).size, `${scope} collapses two outcomes into one message`).toBe(
        DIGITAL_CODES.length,
      );
    });

    it(`${scope}: the pre-split code still translates`, () => {
      // Records and older responses say `resend_rate_limited`; the legacy key must
      // keep working next to the new one (owner rule: never break a writer).
      expect(i18n.t(digitalProblemKey({ code: 'resend_rate_limited' }, scope), { lng: 'fa' })).toBe(
        i18n.t(digitalProblemKey({ code: 'digital_resend_rate_limited' }, scope), { lng: 'fa' }),
      );
    });

    it(`${scope}: an unknown, uncoded or transport failure is the generic sentence`, () => {
      const generic = i18n.t(`${scope}.digital.errorGeneric`, { lng: 'fa' });
      for (const error of [{ code: 'totally_made_up' }, {}, undefined, new Error('offline'), null]) {
        expect(digitalProblemKey(error, scope), String(error)).toBe(`${scope}.digital.errorGeneric`);
      }
      // The fallback is real copy, not a raw key.
      expect(generic).not.toBe(`${scope}.digital.errorGeneric`);
    });

    it(`${scope}: an allow-listed shared code keeps the eager errors.* copy`, () => {
      // `product_not_found` is not digital-specific, so it must not gain a second
      // translation inside the lazy bundle — §11.2 keeps one home per code.
      expect(digitalProblemKey({ code: 'product_not_found' }, scope)).toBe('errors.product_not_found');
      expect(digitalProblemKey({ code: 'file_too_large' }, scope)).toBe('errors.file_too_large');
    });
  }

  it('never renders a raw server detail or title', () => {
    // A 429 body also carries `retryAfterSeconds` and an English `detail`; only the
    // code may reach visible text.
    const body = {
      code: 'digital_resend_rate_limited',
      detail: 'Too many resend attempts for this order.',
      title: 'Too Many Requests',
      status: 429,
      retryAfterSeconds: 42,
    };
    const rendered = i18n.t(digitalProblemKey(body, 'buyer'), { lng: 'fa' });
    expect(rendered).not.toContain('Too many');
    expect(rendered).not.toContain('429');
    expect(rendered).not.toContain('42');
  });
});

describe('backInStockFailure — the two BackInStockService refusals', () => {
  it('reads the code first: 409 product_in_stock is not «already back»', () => {
    expect(backInStockFailure({ status: 409, code: 'product_in_stock' })).toBe('productInStock');
    expect(backInStockFailure({ status: 422, code: 'product_not_available' })).toBe(
      'productNotAvailable',
    );
  });

  it('falls back to the status: an uncoded 409 is the legacy «back, refresh» answer', () => {
    expect(backInStockFailure({ status: 409 })).toBe('alreadyBack');
    expect(backInStockFailure(Object.assign(new Error('conflict'), { status: 409 }))).toBe('alreadyBack');
  });

  it('treats everything else as a plain failure', () => {
    for (const error of [{ status: 500 }, { status: 429, code: 'rate_limited' }, new Error('offline'), undefined, null]) {
      expect(backInStockFailure(error), String(error)).toBe('failed');
    }
  });

  it('resolves all four leaves in both languages', () => {
    for (const [outcome, en, fa] of [
      ['failed', 'Could not save. Try again.', 'ثبت نشد؛ دوباره تلاش کنید.'],
      ['alreadyBack', 'This product is back in stock — refresh the page.', 'این کالا دوباره موجود شده است؛ صفحه را تازه کنید.'],
      ['productInStock', 'This product is in stock — no alert needed. You can buy it now.', 'این کالا موجود است؛ نیازی به اعلان نیست. همین حالا می‌توانید بخرید.'],
      ['productNotAvailable', 'This product is no longer sold here, so no restock alert can be set.', 'این کالا دیگر برای فروش عرضه نمی‌شود؛ اعلان موجودی هم ثبت نمی‌شود.'],
    ] as const) {
      expect(i18n.t(`storefront.backInStock.${outcome}`, { lng: 'en' }), `${outcome} en`).toBe(en);
      expect(i18n.t(`storefront.backInStock.${outcome}`, { lng: 'fa' }), `${outcome} fa`).toBe(fa);
    }
  });
});
