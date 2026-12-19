import '@/shared/lib/i18n-v030c';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { couponCodeHasWhitespace } from '@/shared/lib/coupon-code';
import { formatMoney, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { Check } from '@/shared/ui/icons';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import type { CartCouponState } from './cart-coupon';

/**
 * v0.3.0-b4 W3 — the buyer coupon box above the cart totals (request §5.7).
 *
 * The case-sensitive code input is isolated LTR. Enter applies (native
 * form submit), «اعمال» applies, «حذف» removes and restores the server totals.
 * Errors are the mapped `errors.coupon_*` copy with the raw detail only in
 * `data-error-detail`.
 */
export function CartCouponBox({ coupon, currency }: { coupon: CartCouponState; currency: string }) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const inputId = useId();
  const [draft, setDraft] = useState('');

  const whitespaceError = couponCodeHasWhitespace(draft) ? t('errors.coupon_code_whitespace') : null;

  const applied = coupon.couponCode;
  const appliedPreview = coupon.preview;

  return (
    <Card className="space-y-3" data-testid="cart-coupon-box">
      {/* D6 — the field's own <Label> is the single «کد تخفیف» heading; the
          duplicate card <h2> printed the same phrase twice. */}
      {applied ? (
        <div
          data-testid="cart-coupon-applied"
          className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-success-foreground/40 bg-success-soft px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Check className="size-4 shrink-0 text-success-foreground" aria-hidden="true" />
            <span className="text-caption text-success-foreground">
              {t('storefront.coupon.applied')}
            </span>
            <bdi
              dir="ltr"
              className="min-w-0 truncate font-bold text-success-foreground [unicode-bidi:isolate]"
            >
              {applied}
            </bdi>
          </div>
          {appliedPreview ? (
            <bdi className="tabular-nums shrink-0 text-caption font-bold text-success-foreground">
              −{formatMoney(toNumber(appliedPreview.discountAmount), currency, lang)}
            </bdi>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={coupon.remove}
          >
            {t('storefront.coupon.remove')}
          </Button>
        </div>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft !== '' && !whitespaceError) {
              coupon.apply(draft);
            }
          }}
        >
          <Label htmlFor={inputId}>{t('storefront.coupon.inputLabel')}</Label>
          <div className="flex gap-2">
            <Input
              id={inputId}
              className="min-w-0 flex-1 text-start"
              dir="ltr"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t('storefront.coupon.placeholder')}
              aria-describedby={whitespaceError || coupon.errorMessage ? `${inputId}-error` : undefined}
              aria-invalid={Boolean(whitespaceError || coupon.errorMessage)}
              data-testid="cart-coupon-input"
            />
            <Button
              type="submit"
              className="shrink-0"
              disabled={draft === '' || Boolean(whitespaceError) || coupon.isApplying}
              data-testid="cart-coupon-apply"
            >
              {coupon.isApplying
                ? t('storefront.coupon.applying')
                : t('storefront.coupon.apply')}
            </Button>
          </div>
        </form>
      )}

      {whitespaceError || coupon.errorMessage ? (
        <p
          id={`${inputId}-error`}
          role="alert"
          data-testid="cart-coupon-error"
          data-error-detail={coupon.errorDetail}
          className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-caption text-destructive-soft-foreground"
        >
          {whitespaceError || coupon.errorMessage}
        </p>
      ) : null}
    </Card>
  );
}
