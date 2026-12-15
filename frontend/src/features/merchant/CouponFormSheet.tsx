import '@/shared/lib/i18n-v030c';
import '@/shared/lib/i18n-v070-storefront';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, extractProblemMessage, problemMessage } from '@/shared/api/client';
import { couponCodeHasWhitespace, normalizeCouponCode } from '@/shared/lib/coupon-code';
import { formatNumber, getCurrencyUnit } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { JALALI_CALENDAR_SUPPORTED } from '@/shared/lib/jalali';
import { triggerHaptic } from '@/shared/lib/telegram';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { Calendar } from '@/shared/ui/icons';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { MoneyInput } from '@/shared/ui/money-input';
import { Select } from '@/shared/ui/select';
import { Switch } from '@/shared/ui/switch';
import {
  buildCreateCouponPayload,
  buildUpdateCouponPayload,
  COUPON_CODE_MAX_LENGTH,
  couponFormError,
  couponToForm,
  couponsFamilyKey,
  emptyCouponForm,
  useMerchantTagsQuery,
  type CouponDto,
  type CouponFormState,
  type CouponType,
} from './coupons-api';
import { JalaliDateInput } from './jalali-date-input';

/**
 * The «کدهای تخفیف» create/edit sheet (request §5.3/§5.4, ADR-0011).
 *
 * Every field is prefilled from the row being edited; validation mirrors the
 * server contract client-side (percent 1–100 integer, fixed > 0, optional
 * non-negative min order, positive cap, 1–1,000,000 usage limit, expiry after
 * start) and any server problem still maps through `t('errors.…')` — raw
 * `detail` never becomes visible text, it only travels in `data-error-detail`.
 */
export function CouponFormSheet({
  open,
  editing,
  currency,
  tenantKey,
  onClose,
}: {
  open: boolean;
  /** `null` = create; otherwise the row being edited. */
  editing: CouponDto | null;
  currency: string;
  tenantKey: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  /**
   * v0.5.0 item 7 — the Persian sheet shows Jalali; the English sheet keeps the native
   * date input. `JALALI_CALENDAR_SUPPORTED` guards the ICU build: if this runtime has no
   * Persian calendar data the sheet falls back to the native picker instead of showing a
   * field that could never accept a date.
   */
  const jalaliDates = lang === 'fa' && JALALI_CALENDAR_SUPPORTED;
  /** Labels always carry the native currency name, never the wire code (§2.1). */
  const currencyUnit = getCurrencyUnit(currency, lang);
  const queryClient = useQueryClient();
  const tagsQuery = useMerchantTagsQuery(tenantKey);
  const [form, setForm] = useState<CouponFormState>(() =>
    editing ? couponToForm(editing) : emptyCouponForm(),
  );
  const [validationKey, setValidationKey] = useState<string | null>(null);
  /**
   * v0.5.0 item 7 — the Jalali fields keep their own text (a half-typed date has no
   * ISO form), so the sheet can only learn about unparseable input from the fields
   * themselves. While either one is unparseable the submit stays disabled instead
   * of quietly sending a payload with the date missing.
   */
  const [startsInvalid, setStartsInvalid] = useState(false);
  const [expiresInvalid, setExpiresInvalid] = useState(false);
  const datesInvalid = startsInvalid || expiresInvalid;
  const [serverError, setServerError] = useState<{ message: string; detail: string } | null>(null);

  // Re-seed the draft every time the sheet opens so a cancelled edit never leaks
  // into the next open.
  useEffect(() => {
    if (open) {
      setForm(editing ? couponToForm(editing) : emptyCouponForm());
      setValidationKey(null);
      setServerError(null);
    }
  }, [open, editing]);

  const invalidateCoupons = () => {
    void queryClient.invalidateQueries({ queryKey: couponsFamilyKey(tenantKey) });
  };

  const createMutation = useMutation({
    mutationFn: async (payload: ReturnType<typeof buildCreateCouponPayload>) => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/coupons', { body: payload });
      if (error || !data) {
        throw error ?? new Error('Coupon create failed');
      }
      return data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      invalidateCoupons();
      onClose();
    },
    onError: (error) => {
      triggerHaptic('error');
      setServerError({
        message: problemMessage(error, t),
        detail: extractProblemMessage(error, ''),
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({
      id,
      payload,
    }: {
      id: string;
      payload: ReturnType<typeof buildUpdateCouponPayload>;
    }) => {
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/coupons/{id}', {
        params: { path: { id } },
        body: payload,
      });
      if (error || !data) {
        throw error ?? new Error('Coupon update failed');
      }
      return data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      invalidateCoupons();
      onClose();
    },
    onError: (error) => {
      triggerHaptic('error');
      setServerError({
        message: problemMessage(error, t),
        detail: extractProblemMessage(error, ''),
      });
    },
  });

  const isSaving = createMutation.isPending || updateMutation.isPending;
  /**
   * §2.1 — codes are case-sensitive on the wire, so ANY whitespace (leading,
   * trailing or interior) is refused inline the moment it is typed and the
   * submit stays disabled; the server's 422 `coupon_code_whitespace` is the
   * backstop, not the first line of defence.
   */
  const codeHasWhitespace = couponCodeHasWhitespace(form.code);

  const patch = (next: Partial<CouponFormState>) => {
    setForm((current) => ({ ...current, ...next }));
    // A fresh keystroke clears the stale validation banner.
    setValidationKey(null);
  };

  const handleSave = () => {
    const errorKey = couponFormError(form);
    setValidationKey(errorKey);
    if (errorKey) {
      triggerHaptic('error');
      return;
    }
    if (datesInvalid) {
      // The field already shows «تاریخ شمسی نامعتبر است»; never drop the date silently.
      triggerHaptic('error');
      return;
    }
    setServerError(null);
    if (editing) {
      updateMutation.mutate({ id: editing.id, payload: buildUpdateCouponPayload(form) });
    } else {
      createMutation.mutate(buildCreateCouponPayload(form));
    }
  };

  const typeOptions: Array<{ value: CouponType; label: string }> = [
    { value: 'percent', label: t('merchant.coupons.typePercent') },
    { value: 'fixed', label: t('merchant.coupons.typeFixed') },
  ];

  /**
   * §2.5 — the tag select is fed by the same `GET /merchant/tags` list the
   * customers page uses. While that request is in flight (or if it failed) the
   * row being edited still shows its own tag from `applicableTagName`, so the
   * preselection never flashes blank.
   */
  const tags = tagsQuery.data ?? [];
  const currentTagId = form.applicableTagId;
  const pendingTagName =
    currentTagId !== null && !tags.some((tag) => tag.id === currentTagId)
      ? (editing?.applicableTagName ?? null)
      : null;

  return (
    // 6.3 — one clear rule between the header the sheet keeps fixed and the body that
    // scrolls. `shrink-0` is the other half of it: the header and the grip have no flex basis
    // of their own, so under the height cap of `size="tall"` they used to compress and clip
    // the title while the rule stayed put.
    <BottomSheet
      open={open}
      onClose={onClose}
      title={editing ? t('merchant.coupons.editTitle') : t('merchant.coupons.createTitle')}
      description={t('merchant.coupons.sheetHint')}
      size="tall"
      headerClassName="shrink-0 rounded-t-card border-b border-border bg-card pb-3"
      footer={
        <Button
          type="button"
          className="w-full"
          disabled={isSaving || codeHasWhitespace || datesInvalid}
          onClick={handleSave}
          data-testid="coupon-save"
        >
          {editing ? t('common.save') : t('merchant.coupons.createAction')}
        </Button>
      }
    >
      {/* The body keeps a little air under the 6.3 divider so the first label does not touch it. */}
      <div className="space-y-4 pt-3">
        <div className="space-y-1.5">
          <Label htmlFor="coupon-code">{t('merchant.coupons.codeLabel')}</Label>
          <Input
            id="coupon-code"
            dir="ltr"
            /* 6.4a — `dir="ltr"` isolates the code (contract: Latin, never case-folded) so the
               placeholder «مثلاً NOWRUZ25» is not mirrored; `text-end` then puts both the hint
               and the typed code against the right edge of the RTL form, where the label is.
               Direction and alignment are two separate decisions and this is the only pairing
               that keeps a Latin run literal *and* the field visually part of a Persian form. */
            className="text-end"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={COUPON_CODE_MAX_LENGTH}
            value={form.code}
            onChange={(event) => patch({ code: event.target.value })}
            onBlur={() => {
              // 6.x — the API rejects any whitespace in a code, so the field cleans what was
              // typed once the merchant leaves it (the inline error above still explains the
              // problem while typing). `build*CouponPayload` normalises again, so a code can
              // never reach the wire with a space even if the blur is skipped.
              const normalized = normalizeCouponCode(form.code);
              if (normalized !== form.code) {
                patch({ code: normalized });
              }
            }}
            placeholder={t('merchant.coupons.codePlaceholder')}
            aria-invalid={
              codeHasWhitespace ||
              validationKey === 'merchant.coupons.validation.codeRequired' ||
              validationKey === 'merchant.coupons.validation.codeLength' ||
              undefined
            }
            aria-describedby={codeHasWhitespace ? 'coupon-code-whitespace-error' : undefined}
            data-testid="coupon-code-input"
          />
          {codeHasWhitespace ? (
            <p
              id="coupon-code-whitespace-error"
              role="alert"
              data-testid="coupon-code-whitespace"
              className="text-caption text-destructive-soft-foreground"
            >
              {t('errors.coupon_code_whitespace')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label>{t('merchant.coupons.typeLabel')}</Label>
          <FilterChips<CouponType>
            mode="single"
            ariaLabel={t('merchant.coupons.typeLabel')}
            options={typeOptions}
            selected={[form.type]}
            onToggle={(type) => patch({ type })}
          />
        </div>

        {form.type === 'percent' ? (
          <div className="space-y-1.5">
            <Label htmlFor="coupon-value">{t('merchant.coupons.valuePercentLabel')}</Label>
            <Input
              id="coupon-value"
              dir="ltr"
              className="text-start tabular-nums"
              inputMode="numeric"
              autoComplete="off"
              value={form.value}
              onChange={(event) => patch({ value: event.target.value })}
              placeholder={formatNumber(25, lang)}
              aria-invalid={
                validationKey === 'merchant.coupons.validation.percentRange' || undefined
              }
              data-testid="coupon-value-input"
            />
          </div>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="coupon-value">
              {t('merchant.coupons.valueFixedLabel', { currency: currencyUnit })}
            </Label>
            <MoneyInput
              id="coupon-value"
              currency={currency}
              value={form.value}
              onChange={(raw) => patch({ value: raw })}
              placeholder={formatNumber(100_000, lang)}
              aria-invalid={
                validationKey === 'merchant.coupons.validation.fixedPositive' || undefined
              }
              data-testid="coupon-value-input"
              /* §2.1 — amount fields match the percent/usage fields: LTR + start. */
              className="text-start"
            />
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="coupon-min-order">
            {t('merchant.coupons.minOrderLabel', { currency: currencyUnit })}
          </Label>
          <MoneyInput
            id="coupon-min-order"
            currency={currency}
            value={form.minOrderAmount}
            onChange={(raw) => patch({ minOrderAmount: raw })}
            placeholder={formatNumber(500_000, lang)}
            aria-invalid={
              validationKey === 'merchant.coupons.validation.minOrderInvalid' || undefined
            }
            data-testid="coupon-min-order-input"
            className="text-start"
          />
          <p className="text-caption text-muted-foreground">{t('merchant.coupons.minOrderHint')}</p>
        </div>

        {form.type === 'percent' ? (
          <div className="space-y-1.5">
            <Label htmlFor="coupon-max-discount">
              {t('merchant.coupons.maxDiscountLabel', { currency: currencyUnit })}
            </Label>
            <MoneyInput
              id="coupon-max-discount"
              currency={currency}
              value={form.maxDiscountAmount}
              onChange={(raw) => patch({ maxDiscountAmount: raw })}
              placeholder={formatNumber(50_000, lang)}
              aria-invalid={
                validationKey === 'merchant.coupons.validation.maxDiscountInvalid' || undefined
              }
              data-testid="coupon-max-discount-input"
              className="text-start"
            />
            <p className="text-caption text-muted-foreground">
              {t('merchant.coupons.maxDiscountHint')}
            </p>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="coupon-usage-limit">{t('merchant.coupons.usageLimitLabel')}</Label>
          <Input
            id="coupon-usage-limit"
            dir="ltr"
            className="text-start tabular-nums"
            inputMode="numeric"
            autoComplete="off"
            value={form.usageLimit}
            onChange={(event) => patch({ usageLimit: event.target.value })}
            placeholder={formatNumber(50, lang)}
            aria-invalid={
              validationKey === 'merchant.coupons.validation.usageLimitInvalid' || undefined
            }
            data-testid="coupon-usage-limit-input"
          />
          <p className="text-caption text-muted-foreground">
            {t('merchant.coupons.usageLimitHint')}
          </p>
        </div>

        {/* §2.1 — the date fields carry a calendar affordance + hint and live in the
            sheet's scroll region, so they are always reachable above the sticky
            «ساخت کد» footer (P0-3 keeps them out from behind the submit). */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="coupon-starts-at">{t('merchant.coupons.startsAtLabel')}</Label>
            {jalaliDates ? (
              <JalaliDateInput
                id="coupon-starts-at"
                value={form.startsAt}
                onChange={(iso) => patch({ startsAt: iso })}
                onInvalidChange={setStartsInvalid}
                describedBy="coupon-dates-hint"
                testId="coupon-starts-at-input"
              />
            ) : (
              /* 6.1 — same RTL inset fix as the Jalali field: the wrapper owns `dir` so the
                 logical `end-*` icon and the `pe-*` inset reserve space on the same edge. */
              <div className="relative" dir="ltr">
                <Input
                  id="coupon-starts-at"
                  type="date"
                  className="appearance-none tabular-nums pe-10 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0"
                  value={form.startsAt}
                  onChange={(event) => patch({ startsAt: event.target.value })}
                  aria-describedby="coupon-dates-hint"
                  data-testid="coupon-starts-at-input"
                />
                <Calendar
                  className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="coupon-expires-at">{t('merchant.coupons.expiresAtLabel')}</Label>
            {jalaliDates ? (
              <JalaliDateInput
                id="coupon-expires-at"
                value={form.expiresAt}
                onChange={(iso) => patch({ expiresAt: iso })}
                onInvalidChange={setExpiresInvalid}
                invalid={validationKey === 'merchant.coupons.validation.windowInvalid'}
                describedBy={
                  validationKey === 'merchant.coupons.validation.windowInvalid'
                    ? undefined
                    : 'coupon-dates-hint'
                }
                testId="coupon-expires-at-input"
              />
            ) : (
              <div className="relative" dir="ltr">
                <Input
                  id="coupon-expires-at"
                  type="date"
                  className="appearance-none tabular-nums pe-10 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0"
                  value={form.expiresAt}
                  onChange={(event) => patch({ expiresAt: event.target.value })}
                  aria-invalid={
                    validationKey === 'merchant.coupons.validation.windowInvalid' || undefined
                  }
                  aria-describedby={
                    validationKey === 'merchant.coupons.validation.windowInvalid'
                      ? undefined
                      : 'coupon-dates-hint'
                  }
                  data-testid="coupon-expires-at-input"
                />
                <Calendar
                  className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
              </div>
            )}
          </div>
        </div>
        <p id="coupon-dates-hint" className="text-caption text-muted-foreground">
          {/* The labels already say «(اختیاری)»; the hint repeats it no longer (6.x). */}
          {t(jalaliDates ? 'merchant.coupons.jalaliHintPlain' : 'merchant.coupons.dateHintPlain')}
        </p>

        {/* §2.5 — advanced conditions. Both controls are optional refinements:
            the tag select defaults to «همهٔ مشتریان» and the discounted-products
            switch defaults to ON, so an untouched sheet behaves like a classic
            coupon. */}
        <div className="space-y-1.5">
          <Label htmlFor="coupon-applicable-tag">{t('merchant.coupons.applicableTagLabel')}</Label>
          <Select
            id="coupon-applicable-tag"
            value={currentTagId ?? ''}
            onChange={(event) => patch({ applicableTagId: event.target.value || null })}
            data-testid="coupon-tag-select"
          >
            <option value="">{t('merchant.coupons.applicableTagAll')}</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
            {pendingTagName && currentTagId ? (
              <option key={currentTagId} value={currentTagId}>
                {pendingTagName}
              </option>
            ) : null}
          </Select>
          <p className="text-caption text-muted-foreground">
            {t('merchant.coupons.applicableTagHint')}
          </p>
          {tagsQuery.isError ? (
            <p className="text-caption text-destructive-soft-foreground" data-testid="coupon-tag-error">
              {t('app.errorGeneric')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="coupon-allow-discounted" className="min-w-0">
              {t('merchant.coupons.allowOnDiscountedLabel')}
            </Label>
            <span className="shrink-0">
              <Switch
                id="coupon-allow-discounted"
                checked={form.allowOnDiscountedProducts}
                onCheckedChange={(allowOnDiscountedProducts) =>
                  patch({ allowOnDiscountedProducts })
                }
                ariaLabel={t('merchant.coupons.allowOnDiscountedLabel')}
              />
            </span>
          </div>
          <p className="text-caption text-muted-foreground">
            {t('merchant.coupons.allowOnDiscountedHint')}
          </p>
        </div>

        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="coupon-active" className="shrink-0">
            {t('merchant.coupons.activeLabel')}
          </Label>
          <Switch
            id="coupon-active"
            checked={form.isActive}
            onCheckedChange={(isActive) => patch({ isActive })}
            ariaLabel={t('merchant.coupons.activeLabel')}
          />
        </div>

        {validationKey ? (
          <p role="alert" className="text-caption text-destructive">
            {t(validationKey)}
          </p>
        ) : null}

        {serverError ? (
          <p
            role="alert"
            data-testid="coupon-server-error"
            data-error-detail={serverError.detail}
            className="text-caption text-destructive"
          >
            {serverError.message}
          </p>
        ) : null}
      </div>
    </BottomSheet>
  );
}
