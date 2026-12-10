import { describe, expect, it } from 'vitest';
import en from '@/locales/en.json';
import fa from '@/locales/fa.json';

function leaves(value: unknown, prefix = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[prefix, value]];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`Expected a translation string or object at ${prefix}`);
  }
  return Object.entries(value).flatMap(([key, child]) =>
    leaves(child, prefix ? `${prefix}.${key}` : key),
  );
}

function interpolationSlots(value: string): string[] {
  return [...value.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map((match) => match[1] ?? '').sort();
}

describe('v0.3.0-b7 locale copy contract', () => {
  const english = new Map(leaves(en));
  const persian = new Map(leaves(fa));

  it('keeps every recursive leaf key in both locales', () => {
    expect([...persian.keys()].sort()).toEqual([...english.keys()].sort());
    expect(english.size).toBe(962);
    expect(persian.size).toBe(962);
  });

  it('preserves interpolation names and occurrence counts for every key', () => {
    for (const [key, englishValue] of english) {
      expect(interpolationSlots(persian.get(key) ?? ''), key).toEqual(interpolationSlots(englishValue));
    }
  });

  it('retains the five frozen B6 translations in each locale', () => {
    expect(fa.orders.chatInTelegram).toBe('پیام در تلگرام');
    expect(fa.storefront.checkout.cardStepsTitle).toBe('سه مرحله پرداخت کارت‌به‌کارت');
    expect(fa.storefront.checkout.cardStep1).toBe('شماره کارت را کپی کنید و مبلغ دقیق را واریز کنید');
    expect(fa.storefront.checkout.cardStep2).toBe('تصویر فیش واریزی را پیوست کنید');
    expect(fa.storefront.checkout.cardStep3).toBe('سفارش را ثبت نهایی کنید');
    expect(en.orders.chatInTelegram).toBe('Message in Telegram');
    expect(en.storefront.checkout.cardStepsTitle).toBe('Three steps to pay card-to-card');
    expect(en.storefront.checkout.cardStep1).toBe('Copy the card number and transfer the exact amount');
    expect(en.storefront.checkout.cardStep2).toBe('Attach the transfer receipt image');
    expect(en.storefront.checkout.cardStep3).toBe('Submit the order');
  });

  it('uses concise discount and coupon copy without losing limits or slots', () => {
    expect(fa.merchant.discounts.subtitleProducts).toBe('تخفیف درصدی یا مبلغی برای یک دسته یا چند محصول انتخابی.');
    expect(fa.merchant.discounts.selectedCount).toBe('{{count}} محصول انتخاب شد');
    expect(fa.merchant.coupons.sheetHint).toBe('خریدار کد را در سبد خرید وارد می‌کند تا تخفیف خودکار از مبلغ سفارش کم شود.');
    expect(fa.merchant.coupons.minOrderHint).toBe('اگر جمع کالاهای سبد کمتر از این مبلغ باشد، کد قابل استفاده نیست.');
    expect(fa.merchant.coupons.maxDiscountLabel).toBe('بیشترین مبلغ تخفیف ({{currency}})');
  });

  it('uses consistent Persian half-spacing in order states and checkout', () => {
    expect(fa.orders.statuses).toEqual({
      Pending: 'در انتظار تأیید',
      Confirmed: 'تأییدشده',
      Preparing: 'در حال آماده‌سازی',
      Shipped: 'ارسال‌شده',
      Delivered: 'تحویل‌شده',
      Cancelled: 'لغوشده',
    });
    expect(fa.orders.stageCurrent).toBe('مرحله فعلی');
    expect(fa.storefront.notePlaceholder).toBe('نشانی، زمان تحویل یا توضیحات تکمیلی…');
    expect(fa.storefront.checkout.stepDone).toBe('تکمیل‌شده');
  });

  it('keeps channel labels and prepared-post feedback clear in both locales', () => {
    expect(fa.merchant.refinements.settingsChannelLabel).toBe('نشانی یا شناسه کانال تلگرام فروشنده');
    expect(fa.merchant.share.channelPost).toBe('پست آماده محصول');
    expect(fa.merchant.share.copied).toBe('متن پست کپی شد');
    expect(en.merchant.share.copied).toBe('Post text copied');
  });
});
