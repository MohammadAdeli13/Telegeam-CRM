// v0.6.0 F2b copy (the composer, the preview and the history) rides the lazy
// `i18n-v060` bundle so the entry chunk stays untouched (ADR-0019 §11.1).
import '@/shared/lib/i18n-v060';
// The QA-sweep strings (the «used of max» counter) ride their own lazy bundle.
import '@/shared/lib/i18n-v070-merchant-a';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  campaignProblemKey,
  createCampaign,
  previewCampaignAudience,
  retryAfterSecondsOf,
  sendCampaignTest,
  type CampaignAudienceRequest,
  type CampaignAudienceType,
  type CampaignCtaType,
  type CampaignDraftRequest,
  type CampaignPreviewDto,
} from '@/shared/api/campaigns';
import { apiClient } from '@/shared/api/client';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { SearchableCombobox } from '@/shared/ui/searchable-combobox';
import { Select } from '@/shared/ui/select';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';
import { useIdempotencyKey } from '../idempotency-key';
import { AudiencePicker } from './AudiencePicker';
import { CampaignConfirmDialog } from './CampaignConfirmDialog';
import { CampaignPreviewBubble } from './CampaignPreviewBubble';
import {
  CAMPAIGN_BODY_MAX,
  CAMPAIGN_TITLE_MAX,
  TOKEN_CUSTOMER_NAME,
  TOKEN_SHOP_NAME,
  draftProblemKeys,
  insertTokenAt,
} from './campaign-rules';

type Tag = components['schemas']['TagDto'];
type Product = components['schemas']['ProductDto'];

/**
 * v0.6.0 F2b — «ارسال پیام جدید» (§5.5).
 *
 * The draft lives entirely in this component; nothing is copied into a store and
 * nothing is fetched until the merchant opens the confirmation step, so a half
 * typed message costs zero requests. The `Idempotency-Key` is minted once per
 * composer open (`useIdempotencyKey` keys it on the draft): a retry after a
 * transport failure replays the same key, editing the draft mints a new one, and
 * a successful send resets it.
 */
export interface CampaignComposerProps {
  tenantKey: string;
  shopName: string;
  /** Called after a successful create so the page can open the history tab. */
  onCreated: () => void;
}

const CTA_OPTIONS: ReadonlyArray<{ value: CampaignCtaType; copyKey: string }> = [
  { value: 'None', copyKey: 'merchant.campaigns.ctaNone' },
  { value: 'Storefront', copyKey: 'merchant.campaigns.ctaStorefront' },
  { value: 'Product', copyKey: 'merchant.campaigns.ctaProduct' },
];

export function CampaignComposer({ tenantKey, shopName, onCreated }: CampaignComposerProps) {
  const { t, i18n } = useTranslation();
  const language = normalizeLanguage(i18n.language);
  const fieldId = useId();

  const [audience, setAudience] = useState<CampaignAudienceType>('All');
  const [tagId, setTagId] = useState<string | null>(null);
  const [inactiveDays, setInactiveDays] = useState('30');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [cta, setCta] = useState<CampaignCtaType>('None');
  const [ctaProductId, setCtaProductId] = useState<string | null>(null);
  const [ctaProductName, setCtaProductName] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<{ key: string; retry: number | null } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [preview, setPreview] = useState<CampaignPreviewDto | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  const audienceRequest: CampaignAudienceRequest = useMemo(
    () => ({
      audienceType: audience,
      filterTagId: audience === 'ByTag' ? tagId : null,
      inactiveDays: audience === 'InactiveDays' ? Number(inactiveDays) : null,
    }),
    [audience, tagId, inactiveDays],
  );

  const draft: CampaignDraftRequest = useMemo(
    () => ({
      ...audienceRequest,
      title: title.trim(),
      messageBody: body,
      ctaType: cta,
      ctaProductId: cta === 'Product' ? ctaProductId : null,
    }),
    [audienceRequest, title, body, cta, ctaProductId],
  );

  const payloadKey = useMemo(() => JSON.stringify(draft), [draft]);
  const { idempotencyKey, resetIdempotencyKey } = useIdempotencyKey(payloadKey, true);

  const tagsQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'tags'],
    queryFn: async (): Promise<Tag[]> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/tags');
      if (error || !data) {
        throw new Error('Failed to load tags');
      }
      return data;
    },
    enabled: audience === 'ByTag',
    staleTime: 5 * 60_000,
  });

  const productsQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'products', 'campaign-cta', productSearch],
    queryFn: async (): Promise<Product[]> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products', {
        params: { query: { page: 1, pageSize: 20, q: productSearch || undefined } },
      });
      if (error || !data) {
        throw new Error('Failed to load products');
      }
      return data.items;
    },
    enabled: cta === 'Product',
    staleTime: 60_000,
  });

  const previewMutation = useMutation({
    mutationFn: async (): Promise<CampaignPreviewDto> => {
      const result = await previewCampaignAudience(audienceRequest);
      if (result.error || !result.data) {
        throw result.error ?? { code: 'campaign_preview_failed' };
      }
      return result.data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const result = await createCampaign(draft, idempotencyKey);
      if (result.error) {
        throw result.error;
      }
      return result.data;
    },
  });

  const testMutation = useMutation({
    mutationFn: async () => {
      const result = await sendCampaignTest(draft);
      if (result.error) {
        throw result.error;
      }
      return result.data;
    },
  });

  function problemsOf(): string[] {
    return draftProblemKeys(draft, { tagId, inactiveDays, ctaProductId });
  }

  function insertToken(token: string) {
    // `Textarea` is a plain function component with no `ref` forwarding, so the
    // element is looked up by id (React's `useId` contains colons, which is why
    // `getElementById` is used rather than a selector).
    const node = document.getElementById(`${fieldId}-body`);
    const element = node instanceof HTMLTextAreaElement ? node : null;
    const next = insertTokenAt(
      body,
      token,
      element?.selectionStart ?? null,
      element?.selectionEnd ?? null,
    );
    setBody(next.next);
    triggerHaptic('selection');
    if (element) {
      // Restore the caret after React paints the new value.
      requestAnimationFrame(() => {
        element.focus();
        element.setSelectionRange(next.caret, next.caret);
      });
    }
  }

  async function openConfirm() {
    const found = problemsOf();
    setProblems(found);
    setTestResult(null);
    if (found.length > 0) {
      triggerHaptic('error');
      return;
    }
    setPreview(null);
    setPreviewError(null);
    setCreateError(null);
    setConfirmOpen(true);
    try {
      const result = await previewMutation.mutateAsync();
      setPreview(result);
    } catch (error) {
      setPreviewError(t(campaignProblemKey(error)));
    }
  }

  async function sendTest() {
    const found = problemsOf();
    setProblems(found);
    setTestResult(null);
    if (found.length > 0) {
      triggerHaptic('error');
      return;
    }
    try {
      await testMutation.mutateAsync();
      triggerHaptic('success');
      setTestResult({ key: 'merchant.campaigns.testSent', retry: null });
    } catch (error) {
      triggerHaptic('error');
      setTestResult({ key: campaignProblemKey(error), retry: retryAfterSecondsOf(error) });
    }
  }

  async function send() {
    setCreateError(null);
    try {
      await createMutation.mutateAsync();
      resetIdempotencyKey();
      triggerHaptic('success');
      setConfirmOpen(false);
      setPreview(null);
      onCreated();
    } catch (error) {
      triggerHaptic('error');
      setCreateError(t(campaignProblemKey(error)));
    }
  }

  const ctaLabel =
    cta === 'Storefront'
      ? t('merchant.campaigns.ctaStorefront')
      : cta === 'Product' && ctaProductName
        ? ctaProductName
        : null;

  const productOptions = (productsQuery.data ?? []).map((product) => ({
    value: product.id,
    label: language === 'en' && product.nameEn ? product.nameEn : product.name,
  }));

  return (
    <div className="space-y-6">
      <AudiencePicker
        value={audience}
        onChange={(next) => {
          setAudience(next);
          setProblems([]);
        }}
        tagId={tagId}
        onTagChange={setTagId}
        inactiveDays={inactiveDays}
        onInactiveDaysChange={setInactiveDays}
        tags={tagsQuery.data ?? []}
        tagsLoading={tagsQuery.isLoading}
      />

      <div>
        <Label htmlFor={`${fieldId}-title`}>{t('merchant.campaigns.titleLabel')}</Label>
        <Input
          id={`${fieldId}-title`}
          value={title}
          maxLength={CAMPAIGN_TITLE_MAX}
          onChange={(event) => setTitle(event.target.value)}
          aria-describedby={`${fieldId}-title-hint`}
        />
        <p id={`${fieldId}-title-hint`} className="mt-1 flex flex-wrap justify-between gap-2 text-caption text-muted-foreground">
          <span>{t('merchant.campaigns.titleHint')}</span>
          {/* «۰ از ۱۲۰» — the used count first in both languages, and `bdi` keeps
              the digits in reading order inside the RTL hint line. */}
          <bdi className="tabular-nums" data-testid="campaign-title-counter">
            {t('merchant.campaigns.charCounter', {
              used: formatNumber(title.length, language),
              max: formatNumber(CAMPAIGN_TITLE_MAX, language),
            })}
          </bdi>
        </p>
      </div>

      <div>
        <Label htmlFor={`${fieldId}-body`}>{t('merchant.campaigns.bodyLabel')}</Label>
        {/* `unicode-bidi: plaintext` makes every paragraph take its base direction
            from its own first strong character, so a Persian draft stays RTL while
            an English-first line renders LTR *and* the `{customer_name}` braces
            never mirror. An empty field keeps the inherited RTL placeholder. */}
        <Textarea
          id={`${fieldId}-body`}
          value={body}
          maxLength={CAMPAIGN_BODY_MAX}
          placeholder={t('merchant.campaigns.bodyPlaceholder')}
          onChange={(event) => setBody(event.target.value)}
          aria-describedby={`${fieldId}-body-hint`}
          className="min-h-32 text-start [unicode-bidi:plaintext]"
        />
        <div
          id={`${fieldId}-body-hint`}
          className="mt-1 flex flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground"
        >
          <bdi
            data-testid="campaign-body-counter"
            aria-live="polite"
            className="tabular-nums"
            aria-label={t('merchant.campaigns.counterLabel')}
          >
            {t('merchant.campaigns.charCounter', {
              used: formatNumber(body.length, language),
              max: formatNumber(CAMPAIGN_BODY_MAX, language),
            })}
          </bdi>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => insertToken(TOKEN_CUSTOMER_NAME)}>
            {t('merchant.campaigns.insertCustomerName')}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => insertToken(TOKEN_SHOP_NAME)}>
            {t('merchant.campaigns.insertShopName')}
          </Button>
        </div>
        <p className="mt-1 text-caption text-muted-foreground">
          {t('merchant.campaigns.insertHint')}
        </p>
      </div>

      <div>
        <Label htmlFor={`${fieldId}-cta`}>{t('merchant.campaigns.ctaLabel')}</Label>
        <Select
          id={`${fieldId}-cta`}
          value={cta}
          onChange={(event) => {
            const next = event.target.value as CampaignCtaType;
            setCta(next);
            if (next !== 'Product') {
              setCtaProductId(null);
              setCtaProductName('');
            }
          }}
        >
          {CTA_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.copyKey)}
            </option>
          ))}
        </Select>
        {cta === 'Product' ? (
          <div className="mt-2">
            <SearchableCombobox
              id={`${fieldId}-cta-product`}
              label={t('merchant.campaigns.ctaProductLabel')}
              placeholder={t('merchant.campaigns.ctaProductLabel')}
              searchPlaceholder={t('merchant.campaigns.pickerSearch')}
              showAllLabel={t('merchant.campaigns.pickerShowAll')}
              clearLabel={t('merchant.campaigns.pickerClear')}
              noResultsLabel={t('merchant.campaigns.pickerNoResults')}
              options={productOptions}
              value={ctaProductId}
              loading={productsQuery.isLoading}
              onSearchChange={setProductSearch}
              onChange={(next) => {
                setCtaProductId(next);
                const chosen = productOptions.find((option) => option.value === next);
                setCtaProductName(chosen?.label ?? '');
              }}
            />
          </div>
        ) : null}
      </div>

      {/* The preview shows the literal `{customer_name}` token, exactly as the buyer's
          copy will — the server substitutes the real name per recipient, so a fake
          «مشتری عزیز» made the preview disagree with the outgoing message. */}
      <CampaignPreviewBubble
        body={body}
        shopName={shopName}
        customerName={TOKEN_CUSTOMER_NAME}
        ctaLabel={ctaLabel}
      />

      {problems.length > 0 ? (
        <div role="alert" className="rounded-control border border-destructive/40 bg-destructive-soft px-3 py-2">
          <ul className="list-inside list-disc space-y-1 text-caption text-destructive-soft-foreground">
            {problems.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {testResult ? (
        <p
          role={testResult.retry === null && testResult.key === 'merchant.campaigns.testSent' ? 'status' : 'alert'}
          className={
            testResult.key === 'merchant.campaigns.testSent'
              ? 'text-caption text-success-foreground'
              : 'text-caption text-destructive'
          }
        >
          {t(testResult.key)}
          {testResult.retry !== null ? (
            <span className="ms-2 tabular-nums">
              {t('merchant.campaigns.retryAfterLabel')} {formatNumber(testResult.retry, language)}{' '}
              {t('merchant.campaigns.seconds')}
            </span>
          ) : null}
        </p>
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
        <Button
          type="button"
          onClick={openConfirm}
          disabled={previewMutation.isPending || createMutation.isPending}
          className="w-full sm:w-auto"
        >
          {previewMutation.isPending
            ? t('merchant.campaigns.reviewLoading')
            : t('merchant.campaigns.review')}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={sendTest}
          disabled={testMutation.isPending}
          className="w-full sm:w-auto"
        >
          {testMutation.isPending ? t('merchant.campaigns.testSending') : t('merchant.campaigns.testSend')}
        </Button>
      </div>

      <CampaignConfirmDialog
        open={confirmOpen}
        preview={preview}
        loading={previewMutation.isPending}
        sending={createMutation.isPending}
        error={previewError ?? createError}
        language={language}
        onClose={() => setConfirmOpen(false)}
        onSend={send}
      />
    </div>
  );
}
