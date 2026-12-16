import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, RefreshCw, ShieldAlert } from '@/shared/ui/icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, extractProblemCode } from '@/shared/api/client';
import { formatMoney, getCurrencyUnit, toLatinDigits, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { refinementMessage } from './refinement-messages';
// v0.7.0 — the preview's «affected variants» row copy (lazy bundle).
import '@/shared/lib/i18n-v070-variants';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { MoneyInput } from '@/shared/ui/money-input';
import { Select } from '@/shared/ui/select';
import type { components } from '@/types/api';
import {
  CONVERSION_MODES,
  CURRENCY_CODES,
  defaultModeForPair,
  isModeAllowed,
  type ConversionMode,
  type CurrencyCode,
} from './currency-wizard-rules';

type CurrencyChangePreviewResponse = components['schemas']['CurrencyChangePreviewResponse'];
type CurrencyChangeResultDto = components['schemas']['CurrencyChangeResultDto'];

class CurrencyHttpError extends Error {
  readonly responseStatus: number;
  readonly code: string | null;
  constructor(payload: unknown, responseStatus: number) {
    super('Currency change request failed');
    this.name = 'CurrencyHttpError';
    this.responseStatus = responseStatus;
    this.code = extractProblemCode(payload);
  }
}

function parseOptionalAmount(raw: string): number | null {
  const trimmed = toLatinDigits(raw).trim();
  if (!trimmed) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface CurrencyChangeWizardProps {
  currentCurrency: string;
  role: string | null | undefined;
  onApplied: (targetCurrency: string) => void;
  onReloadShop: () => void;
}

export function CurrencyChangeWizard({
  currentCurrency,
  role,
  onApplied,
  onReloadShop,
}: CurrencyChangeWizardProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);

  const [step, setStep] = useState<1 | 2>(1);
  const [targetCurrency, setTargetCurrency] = useState<CurrencyCode | ''>('');
  const [mode, setMode] = useState<ConversionMode>(defaultModeForPair(currentCurrency, ''));
  const [exchangeRate, setExchangeRate] = useState('');
  const [roundingStep, setRoundingStep] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [exchangeRateError, setExchangeRateError] = useState<string | null>(null);
  const [roundingStepError, setRoundingStepError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [preview, setPreview] = useState<CurrencyChangePreviewResponse | null>(null);
  const [applied, setApplied] = useState<CurrencyChangeResultDto | null>(null);

  const isOwner = role === 'MerchantOwner';
  /**
   * UX-01: the conversion controls only exist once a *valid, different* target is
   * chosen. Every label below reads this non-null value, so the "1 IRT = how many
   * IRT" sentence is structurally unreachable (there is no `|| '—'` fallback left).
   */
  const targetCurrencyCode: CurrencyCode | null =
    targetCurrency !== '' && targetCurrency !== currentCurrency ? targetCurrency : null;

  useEffect(() => {
    setMode((current) => {
      if (targetCurrency && isModeAllowed(currentCurrency, targetCurrency, current)) {
        return current;
      }
      return targetCurrency ? defaultModeForPair(currentCurrency, targetCurrency) : current;
    });
    setAcknowledged(false);
  }, [currentCurrency, targetCurrency]);

  const targetCurrencyError = targetCurrency && targetCurrency === currentCurrency
    ? t('merchant.currencyWizard.sameCurrency')
    : null;

  const resetToStart = () => {
    setStep(1);
    setPreview(null);
    setFormError(null);
    setExchangeRateError(null);
    setRoundingStepError(null);
  };

  const handleApiError = (err: unknown) => {
    const code = extractProblemCode(err);
    // ProblemDetails status is untrusted; only the actual HTTP response determines it.
    const status = err instanceof CurrencyHttpError ? err.responseStatus : null;

    if (code === 'currency_change_stale_preview') {
      triggerHaptic('warning');
      resetToStart();
      setFormError(t('merchant.currencyWizard.stalePreview'));
      onReloadShop();
      return;
    }
    if (code === 'forbidden_role') {
      triggerHaptic('error');
      setForbidden(true);
      return;
    }
    if (code === 'invalid_exchange_rate' || code === 'exchange_rate_must_be_positive') {
      triggerHaptic('error');
      setExchangeRateError(t('merchant.currencyWizard.exchangeRateInvalid'));
      return;
    }
    if (code === 'invalid_rounding_step' || code === 'rounding_step_invalid') {
      triggerHaptic('error');
      setRoundingStepError(t('merchant.currencyWizard.roundingStepInvalid'));
      return;
    }
    if (code === 'mode_not_supported_for_currency_pair') {
      triggerHaptic('error');
      setFormError(t('merchant.currencyWizard.modeNotSupported'));
      return;
    }
    if (code === 'acknowledge_no_conversion_required') {
      triggerHaptic('error');
      setFormError(t('merchant.currencyWizard.ackRequired'));
      return;
    }

    if (code === 'currency_change_failed') {
      triggerHaptic('error');
      setFormError(refinementMessage('currencyServer', i18n.language));
      return;
    }
    if (status === null) {
      const errorName = err && typeof err === 'object' && 'name' in err && typeof err.name === 'string' ? err.name : '';
      triggerHaptic('error');
      setFormError(refinementMessage(errorName === 'AbortError' ? 'currencyAborted' : errorName === 'TimeoutError' ? 'currencyTimeout' : 'currencyNetwork', i18n.language));
      return;
    }
    if (status === 403 || code === 'forbidden' || code === 'forbidden_role') {
      triggerHaptic('error');
      setForbidden(true);
      return;
    }
    if (status === 409) {
      triggerHaptic('warning');
      setFormError(refinementMessage('currencyConflict', i18n.language));
      return;
    }
    if (status === 422) {
      triggerHaptic('error');
      setFormError(refinementMessage('currencyInvalid', i18n.language));
      return;
    }
    if (status >= 500) {
      triggerHaptic('error');
      setFormError(refinementMessage('currencyServerGeneric', i18n.language));
      return;
    }

    triggerHaptic('error');
    setFormError(refinementMessage('currencyServerGeneric', i18n.language));
  };

  const buildBody = () => {
    const rate = mode === 'CustomExchangeRate' ? parseOptionalAmount(exchangeRate) : null;
    const stepValue = mode === 'CustomExchangeRate' ? parseOptionalAmount(roundingStep) : null;
    return {
      targetCurrency,
      mode,
      exchangeRate: rate,
      roundingStep: stepValue,
      acknowledgeNoConversion: mode === 'KeepRawNumbers' ? acknowledged : null,
    };
  };

  const validateStepOne = (): boolean => {
    setFormError(null);
    setExchangeRateError(null);
    setRoundingStepError(null);

    if (!targetCurrency) {
      setFormError(t('merchant.currencyWizard.targetRequired'));
      return false;
    }
    if (targetCurrency === currentCurrency) {
      setFormError(t('merchant.currencyWizard.sameCurrency'));
      return false;
    }
    if (!isModeAllowed(currentCurrency, targetCurrency, mode)) {
      setFormError(t('merchant.currencyWizard.modeNotSupported'));
      return false;
    }
    if (mode === 'CustomExchangeRate') {
      const rate = parseOptionalAmount(exchangeRate);
      if (rate === null || rate <= 0) {
        setExchangeRateError(t('merchant.currencyWizard.exchangeRateInvalid'));
        return false;
      }
    }
    if (mode === 'CustomExchangeRate' && roundingStep.trim()) {
      const parsedStep = parseOptionalAmount(roundingStep);
      if (parsedStep === null || parsedStep < 0) {
        setRoundingStepError(t('merchant.currencyWizard.roundingStepInvalid'));
        return false;
      }
    }
    if (mode === 'KeepRawNumbers' && !acknowledged) {
      setFormError(t('merchant.currencyWizard.ackRequired'));
      return false;
    }
    return true;
  };

  const previewMutation = useMutation({
    mutationFn: async () => {
      const result = await apiClient.POST(
        '/api/v1/merchant/shop/currency-change-preview',
        { body: buildBody(), parseAs: 'text' },
      );
      let payload: unknown = null;
      try { payload = result.data ? JSON.parse(result.data) : null; } catch { /* malformed gateway response */ }
      if (!result.response.ok || result.error || !payload) {
        throw new CurrencyHttpError(payload ?? result.error, result.response.status);
      }
      return payload as CurrencyChangePreviewResponse;
    },
    onSuccess: (data) => {
      triggerHaptic('success');
      setPreview(data);
      setStep(2);
    },
    onError: handleApiError,
  });

  const applyMutation = useMutation({
    mutationFn: async () => {
      const result = await apiClient.POST('/api/v1/merchant/shop/change-currency', {
        body: { fromCurrency: currentCurrency, ...buildBody() },
        parseAs: 'text',
      });
      let payload: unknown = null;
      try { payload = result.data ? JSON.parse(result.data) : null; } catch { /* malformed gateway response */ }
      if (!result.response.ok || result.error || !payload) {
        throw new CurrencyHttpError(payload ?? result.error, result.response.status);
      }
      return payload as CurrencyChangeResultDto;
    },
    onSuccess: (data) => {
      triggerHaptic('success');
      setApplied(data);
      resetToStart();
      void queryClient.invalidateQueries({ queryKey: ['merchant'] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-shop'] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-products'] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-shipping-methods'] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-orders'] });
      onApplied(data.targetCurrency);
    },
    onError: handleApiError,
  });

  if (forbidden || !isOwner) {
    return (
      <div
        role="alert"
        className="flex items-start gap-2 rounded-control border border-warning-foreground/40 bg-warning-soft px-3 py-3 text-xs text-warning-foreground"
      >
        <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{t('merchant.currencyWizard.forbiddenRole')}</span>
      </div>
    );
  }

  const previewSummary = preview ?? applied;
  const requiresAck = preview?.requiresAcknowledgeNoConversion === true;
  // §3.1 — every visible currency token is the localized label; the wire code
  // stays in state, request bodies and `value=` only.
  const currentLabel = getCurrencyUnit(currentCurrency, lang);
  const targetLabel = targetCurrencyCode ? getCurrencyUnit(targetCurrencyCode, lang) : null;

  return (
    <div className="space-y-4">
      {applied ? (
        <div
          role="status"
          className="space-y-1.5 rounded-control border border-success-foreground/40 bg-success-soft px-3 py-2.5 text-xs text-success-foreground"
        >
          <p className="flex items-center gap-1.5 font-semibold">
            <Check className="size-4 shrink-0" aria-hidden="true" />
            <span>{t('merchant.currencyWizard.successTitle')}</span>
          </p>
          <p>{t('merchant.currencyWizard.successDesc', { currency: getCurrencyUnit(applied.targetCurrency, lang) })}</p>
        </div>
      ) : null}

      {!applied && step === 1 ? (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="currency-wizard-target">
              {t('merchant.currencyWizard.targetLabel')}
            </Label>
            <Select
              id="currency-wizard-target"
              value={targetCurrency}
              onChange={(e) => setTargetCurrency(e.target.value as CurrencyCode | '')}
            >
              <option value="">{t('merchant.currencyWizard.targetPlaceholder')}</option>
              {CURRENCY_CODES.filter((code) => code !== currentCurrency).map((code) => (
                <option key={code} value={code}>
                  {t(`currencies.${code}`)}
                </option>
              ))}
            </Select>
          </div>

          {targetCurrencyCode ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="currency-wizard-mode">
                  {t('merchant.currencyWizard.modeLabel')}
                </Label>
                <Select
                  id="currency-wizard-mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as ConversionMode)}
                >
                  {CONVERSION_MODES.map((candidate) => (
                    <option
                      key={candidate}
                      value={candidate}
                      disabled={!isModeAllowed(currentCurrency, targetCurrencyCode, candidate)}
                    >
                      {t(`merchant.currencyWizard.modes.${candidate}`)}
                    </option>
                  ))}
                </Select>
              </div>

              {mode === 'AutoFixedRatio' ? (
                <p className="text-xs text-muted-foreground">
                  {t('merchant.currencyWizard.autoFixedHint')}
                </p>
              ) : null}

              {mode === 'CustomExchangeRate' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="currency-wizard-rate">
                      {t('merchant.currencyWizard.exchangeRateLabel', {
                        from: currentLabel,
                        to: targetLabel,
                      })}
                    </Label>
                    <Input
                      id="currency-wizard-rate"
                      dir="ltr"
                      inputMode="decimal"
                      autoComplete="off"
                      value={exchangeRate}
                      aria-invalid={Boolean(exchangeRateError)}
                      onChange={(e) => {
                        setExchangeRate(e.target.value);
                        setExchangeRateError(null);
                      }}
                      placeholder={t('merchant.currencyWizard.exchangeRatePlaceholder')}
                    />
                    {exchangeRateError ? (
                      <p className="text-xs text-destructive">{exchangeRateError}</p>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="currency-wizard-step">
                      {t('merchant.currencyWizard.roundingStepLabel', {
                        currency: targetLabel,
                      })}
                    </Label>
                    <MoneyInput
                      id="currency-wizard-step"
                      currency={targetCurrency || currentCurrency}
                      value={roundingStep}
                      aria-invalid={Boolean(roundingStepError)}
                      onChange={(raw) => {
                        setRoundingStep(raw);
                        setRoundingStepError(null);
                      }}
                      placeholder={t('merchant.currencyWizard.roundingStepPlaceholder')}
                    />
                    {roundingStepError ? (
                      <p className="text-xs text-destructive">{roundingStepError}</p>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        {t('merchant.currencyWizard.roundingStepHint')}
                      </p>
                    )}
                  </div>
                </div>
              ) : null}

              {mode === 'KeepRawNumbers' ? (
                <div className="space-y-1.5 rounded-control border border-warning-foreground/40 bg-warning-soft p-3">
                  <label
                    htmlFor="currency-wizard-ack"
                    className="flex min-h-11 cursor-pointer items-center gap-2 text-xs font-medium text-foreground"
                  >
                    <input
                      id="currency-wizard-ack"
                      type="checkbox"
                      checked={acknowledged}
                      onChange={(e) => {
                        setAcknowledged(e.target.checked);
                        setFormError(null);
                      }}
                      className="size-4 accent-primary"
                    />
                    <span>{t('merchant.currencyWizard.ackLabel')}</span>
                  </label>
                  <p className="text-xs text-muted-foreground">
                    {t('merchant.currencyWizard.ackHint')}
                  </p>
                </div>
              ) : null}
            </>
          ) : null}

          {formError || targetCurrencyError ? (
            <p role="alert" className="rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {formError ?? targetCurrencyError}
            </p>
          ) : null}

          <div className="flex justify-end">
            <Button
              type="button"
              disabled={previewMutation.isPending}
              onClick={() => {
                if (!validateStepOne()) {
                  return;
                }
                previewMutation.mutate();
              }}
              className="w-full sm:w-auto"
            >
              {previewMutation.isPending
                ? t('merchant.currencyWizard.previewing')
                : t('merchant.currencyWizard.previewCta')}
            </Button>
          </div>
        </div>
      ) : null}

      {!applied && step === 2 && previewSummary ? (
        <div className="space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">
              {t('merchant.currencyWizard.previewTitle')}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t('merchant.currencyWizard.previewCurrencyPair', {
                from: getCurrencyUnit(previewSummary.fromCurrency, lang),
                to: getCurrencyUnit(previewSummary.targetCurrency, lang),
              })}{' '}
              ·{' '}
              {t('merchant.currencyWizard.effectiveRate', {
                rate: String(toNumber(previewSummary.effectiveExchangeRate)),
              })}
            </p>
          </div>

          <div className="space-y-2">
            <PreviewTotalsRow
              label={t('merchant.currencyWizard.productsEntity')}
              count={toNumber(previewSummary.productCount)}
              beforeTotal={toNumber(previewSummary.productTotals.beforeTotal)}
              afterTotal={toNumber(previewSummary.productTotals.afterTotal)}
              fromCurrency={previewSummary.fromCurrency}
              toCurrency={previewSummary.targetCurrency}
              lang={lang}
            />
            {/* v0.7.0 §2.10 — variant prices move with the product, and the server counts
                them, so the merchant sees how many rows the conversion touches. */}
            {toNumber(previewSummary.affectedVariantCount) > 0 ? (
              <p className="ps-1 text-xs text-muted-foreground">
                {t('merchant.currencyWizard.affectedVariants')}:{' '}
                <span className="tabular-nums font-semibold text-foreground">
                  {toNumber(previewSummary.affectedVariantCount)}
                </span>
              </p>
            ) : null}
            <PreviewTotalsRow
              label={t('merchant.currencyWizard.shippingEntity')}
              count={toNumber(previewSummary.shippingMethodCount)}
              beforeTotal={toNumber(previewSummary.shippingTotals.beforeTotal)}
              afterTotal={toNumber(previewSummary.shippingTotals.afterTotal)}
              fromCurrency={previewSummary.fromCurrency}
              toCurrency={previewSummary.targetCurrency}
              lang={lang}
            />
            <div className="flex items-center justify-between gap-3 rounded-control border border-border bg-background px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                {t('merchant.currencyWizard.roundedItems')}
              </span>
              <Badge variant={toNumber(previewSummary.roundedItems) > 0 ? 'warning' : 'secondary'}>
                {String(toNumber(previewSummary.roundedItems))}
              </Badge>
            </div>
          </div>

          {previewSummary.samples.length > 0 ? (
            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-foreground">
                {t('merchant.currencyWizard.samplesTitle')}
              </h4>
              <div className="divide-y divide-border rounded-control border border-border bg-background">
                {previewSummary.samples.map((sample) => (
                  <div
                    key={`${sample.itemType}-${sample.itemId}-${sample.amountKind}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <span className="min-w-0 truncate text-foreground">{sample.name}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {formatMoney(sample.oldAmount, previewSummary.fromCurrency, lang)} →{' '}
                      {formatMoney(sample.newAmount, previewSummary.targetCurrency, lang)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex items-start gap-2 rounded-control border border-warning-foreground/40 bg-warning-soft px-3 py-2 text-xs text-warning-foreground">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-semibold">{t('merchant.currencyWizard.warningsTitle')}</p>
              <p>
                {mode === 'KeepRawNumbers'
                  ? t('merchant.currencyWizard.warningKeepRaw')
                  : t('merchant.currencyWizard.warningConversion')}
              </p>
              <p>{t('merchant.currencyWizard.warningHistory')}</p>
            </div>
          </div>

          {requiresAck ? (
            <div className="space-y-1.5 rounded-control border border-warning-foreground/40 bg-warning-soft p-3">
              <label
                htmlFor="currency-wizard-ack-confirm"
                className="flex min-h-11 cursor-pointer items-center gap-2 text-xs font-medium text-foreground"
              >
                <input
                  id="currency-wizard-ack-confirm"
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                  className="size-4 accent-primary"
                />
                <span>{t('merchant.currencyWizard.ackLabel')}</span>
              </label>
            </div>
          ) : null}

          {formError ? (
            <p role="alert" className="rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {formError}
            </p>
          ) : null}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={applyMutation.isPending}
              onClick={resetToStart}
              className="w-full sm:w-auto"
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              <span>{t('merchant.currencyWizard.backCta')}</span>
            </Button>
            <Button
              type="button"
              disabled={applyMutation.isPending || (requiresAck && !acknowledged)}
              onClick={() => applyMutation.mutate()}
              className="w-full sm:w-auto"
            >
              {applyMutation.isPending
                ? t('merchant.currencyWizard.applying')
                : t('merchant.currencyWizard.confirmCta')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PreviewTotalsRow({
  label,
  count,
  beforeTotal,
  afterTotal,
  fromCurrency,
  toCurrency,
  lang,
}: {
  label: string;
  count: number;
  beforeTotal: number;
  afterTotal: number;
  fromCurrency: string;
  toCurrency: string;
  lang: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-control border border-border bg-background px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">{label}</span>
        <Badge variant="secondary">{t('merchant.currencyWizard.itemCount', { count })}</Badge>
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-2">
        <div>
          <p className="text-[11px] text-muted-foreground">
            {t('merchant.currencyWizard.beforeTotal')}
          </p>
          <p className="tabular-nums font-semibold text-foreground">
            {formatMoney(beforeTotal, fromCurrency, lang)}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">
            {t('merchant.currencyWizard.afterTotal')}
          </p>
          <p className="tabular-nums font-semibold text-primary-text">
            {formatMoney(afterTotal, toCurrency, lang)}
          </p>
        </div>
      </div>
    </div>
  );
}
