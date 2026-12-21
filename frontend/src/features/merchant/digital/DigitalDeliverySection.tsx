import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DIGITAL_NOTE_MAX,
  DIGITAL_STATIC_MAX,
  digitalProblemKey,
  getDigitalConfig,
  updateDigitalConfig,
  type DigitalDeliveryConfigDto,
  type DigitalDeliveryType,
  type UpdateDigitalDeliveryRequest,
} from '@/shared/api/digital';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import '@/shared/lib/i18n-v060';
import '@/shared/lib/i18n-v070-merchant-b';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { ChevronDown, Package, RefreshCw } from '@/shared/ui/icons';
import { SegmentedControl } from '@/shared/ui/segmented-control';
import { Switch } from '@/shared/ui/switch';
import { Textarea } from '@/shared/ui/textarea';
import { DigitalCodesPanel } from './DigitalCodesPanel';
import { DigitalFileField } from './DigitalFileField';

const DELIVERY_TYPES: DigitalDeliveryType[] = ['None', 'CodePool', 'StaticContent', 'FileAsset'];

function toDeliveryType(value: string): DigitalDeliveryType {
  return DELIVERY_TYPES.find((candidate) => candidate === value) ?? 'None';
}

interface DigitalDraft {
  type: DigitalDeliveryType;
  staticText: string;
  note: string;
  syncStock: boolean;
}

function draftFrom(config: DigitalDeliveryConfigDto | null): DigitalDraft {
  return {
    type: config ? toDeliveryType(config.deliveryType) : 'None',
    staticText: config?.staticContentText ?? '',
    note: config?.deliveryNote ?? '',
    syncStock: config?.syncStockWithCodePool ?? false,
  };
}

const TYPE_COPY: Record<DigitalDeliveryType, { label: string; hint: string }> = {
  None: { label: 'merchant.digital.typeNone', hint: 'merchant.digital.typeHintNone' },
  CodePool: { label: 'merchant.digital.typeCodePool', hint: 'merchant.digital.typeHintCodePool' },
  StaticContent: { label: 'merchant.digital.typeStatic', hint: 'merchant.digital.typeHintStatic' },
  FileAsset: { label: 'merchant.digital.typeFile', hint: 'merchant.digital.typeHintFile' },
};

/**
 * The merchant half of v0.6.0's digital delivery: one collapsible section inside
 * the product editor that switches between a code pool, a fixed text and a file.
 *
 * Ownership (§11): the server owns this state — the section reads
 * `GET …/digital-delivery` through TanStack Query and keeps a *draft* only for the
 * fields the merchant has touched (a `null` draft mirrors the response), so a
 * refetch after save never fights local state. Saving is its own mutation, not the
 * product form's: the product save keeps its own optimistic path untouched.
 */
export function DigitalDeliverySection({
  tenantKey,
  productId,
  variantId,
}: {
  tenantKey: string;
  productId: string;
  variantId?: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const titleId = useId();
  const bodyId = useId();
  const staticId = useId();
  const noteId = useId();
  const syncId = useId();

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DigitalDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const configKey = variantId
    ? (['merchant', tenantKey, 'digital-config', productId, variantId] as const)
    : (['merchant', tenantKey, 'digital-config', productId] as const);

  const configQuery = useQuery({
    queryKey: configKey,
    staleTime: 30_000,
    queryFn: async () => {
      const response = await getDigitalConfig(productId, variantId);
      if (response.error || !response.data) {
        throw response.error ?? new Error('digital config failed');
      }
      return response.data;
    },
  });

  const config = configQuery.data ?? null;
  const current = draft ?? draftFrom(config);

  const update = (patch: Partial<DigitalDraft>) => {
    setDraft({ ...current, ...patch });
    setDirty(true);
    setSaved(false);
    setSaveError(null);
    setAttempted(false);
  };

  const saveMutation = useMutation({
    mutationFn: async (body: UpdateDigitalDeliveryRequest) => {
      const response = await updateDigitalConfig(productId, body, variantId);
      if (response.error || !response.data) {
        throw response.error ?? new Error('digital config save failed');
      }
      return response.data;
    },
    onSuccess: async (data) => {
      triggerHaptic('success');
      queryClient.setQueryData(configKey, data);
      setDraft(null);
      setDirty(false);
      setAttempted(false);
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'kpi-products'] });
      if (variantId) {
        await queryClient.invalidateQueries({
          queryKey: ['merchant', tenantKey, 'product-variants', productId],
        });
      }
    },
    onError: (error) => {
      triggerHaptic('error');
      setSaved(false);
      setSaveError(digitalProblemKey(error, 'merchant'));
    },
  });

  const staticMissing = current.type === 'StaticContent' && current.staticText.trim().length === 0;
  const fileMissing = current.type === 'FileAsset' && !config?.file;

  const handleSave = () => {
    setAttempted(true);
    setSaved(false);
    setSaveError(null);
    if (staticMissing || fileMissing) {
      triggerHaptic('error');
      return;
    }
    saveMutation.mutate({
      enabled: current.type !== 'None',
      deliveryType: current.type,
      staticContentText: current.type === 'StaticContent' ? current.staticText.trim() : null,
      deliveryNote: current.note.trim() ? current.note.trim() : null,
      syncStockWithCodePool: current.type === 'CodePool' ? current.syncStock : false,
    });
  };

  const handleUploaded = (next: DigitalDeliveryConfigDto) => {
    queryClient.setQueryData(configKey, next);
    setDraft((previous) => ({ ...(previous ?? draftFrom(next)), type: 'FileAsset' }));
    setDirty(true);
    setSaved(false);
  };

  const free = config?.freeCodeCount ?? 0;
  const claimed = config?.claimedCodeCount ?? 0;

  return (
    <section
      className="rounded-control border border-border bg-card"
      aria-labelledby={titleId}
      data-testid="digital-delivery-section"
    >
      <h3 id={titleId} className="sr-only">
        {t('merchant.digital.title')}
      </h3>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((previous) => !previous)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-control px-3 py-2 text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Package className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate text-label font-semibold text-foreground">{t('merchant.digital.title')}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {config?.enabled ? (
            <Badge variant="info" className="whitespace-nowrap">
              {t(TYPE_COPY[toDeliveryType(config.deliveryType)].label)}
            </Badge>
          ) : null}
          <ChevronDown
            className={cn('size-4 text-muted-foreground transition-transform duration-150', open && 'rotate-180')}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </span>
      </button>

      <div
        id={bodyId}
        role="region"
        aria-labelledby={titleId}
        hidden={!open}
        className="space-y-3 border-t border-border px-3 py-3"
      >
        {configQuery.isPending ? (
          <p role="status" aria-busy="true" className="text-caption text-muted-foreground">
            {t('merchant.digital.title')}
          </p>
        ) : null}

        {configQuery.isError ? (
          <div className="space-y-2 rounded-control border border-destructive/30 bg-background p-3">
            <p className="text-caption text-destructive-soft-foreground">{t('merchant.digital.loadFailed')}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void configQuery.refetch()}>
              <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
              {t('merchant.digital.loadFailed')}
            </Button>
          </div>
        ) : null}

        {!configQuery.isPending && !configQuery.isError ? (
          <>
            <p className="text-caption text-muted-foreground">{t('merchant.digital.hint')}</p>

            <div className="space-y-1">
              <p className="text-label text-foreground">{t('merchant.digital.typeLabel')}</p>
              <div data-testid="digital-type-group">
                <SegmentedControl<DigitalDeliveryType>
                  value={current.type}
                  onChange={(next) => update({ type: next })}
                  options={DELIVERY_TYPES.map((type) => ({ value: type, label: t(TYPE_COPY[type].label) }))}
                  ariaLabel={t('merchant.digital.typeLabel')}
                />
              </div>
              <p className="text-caption text-muted-foreground">{t(TYPE_COPY[current.type].hint)}</p>
            </div>

            {current.type === 'CodePool' ? (
              <>
                <p className="text-caption tabular-nums text-foreground">
                  <bdi>{formatNumber(free, lang)}</bdi> {t('merchant.digital.poolFree')}
                  {' · '}
                  <bdi>{formatNumber(claimed, lang)}</bdi> {t('merchant.digital.poolClaimed')}
                </p>
                <DigitalCodesPanel
                  tenantKey={tenantKey}
                  productId={productId}
                  variantId={variantId}
                  disabled={saveMutation.isPending}
                />
              </>
            ) : null}

            {current.type === 'StaticContent' ? (
              <div className="space-y-1">
                <label htmlFor={staticId} className="block text-label text-foreground">
                  {t('merchant.digital.staticLabel')}
                </label>
                <Textarea
                  id={staticId}
                  rows={3}
                  maxLength={DIGITAL_STATIC_MAX}
                  value={current.staticText}
                  aria-invalid={(attempted && staticMissing) || undefined}
                  disabled={saveMutation.isPending}
                  onChange={(event) => update({ staticText: event.target.value })}
                />
                <p className="text-caption text-muted-foreground">
                  {t('merchantB.digital.staticHelper', { max: formatNumber(DIGITAL_STATIC_MAX, lang) })}
                </p>
                {attempted && staticMissing ? (
                  <p role="status" className="text-caption text-destructive-soft-foreground">
                    {t('merchant.digital.validationTextRequired')}
                  </p>
                ) : null}
              </div>
            ) : null}

            {current.type === 'FileAsset' ? (
              <>
                <DigitalFileField
                  productId={productId}
                  variantId={variantId}
                  file={config?.file ?? null}
                  busy={saveMutation.isPending}
                  onUploaded={handleUploaded}
                  onRemove={() => update({ type: 'None' })}
                />
                {attempted && fileMissing ? (
                  <p role="status" className="text-caption text-destructive-soft-foreground">
                    {t('merchant.digital.validationFileRequired')}
                  </p>
                ) : null}
              </>
            ) : null}

            <div className="flex items-start justify-between gap-2 rounded-control border border-border bg-background px-3 py-1.5">
              <div className="min-w-0">
                <label htmlFor={syncId} className="block text-label text-foreground">
                  {t('merchant.digital.syncLabel')}
                </label>
                <p className="text-caption text-muted-foreground">{t('merchant.digital.syncHint')}</p>
              </div>
              <Switch
                id={syncId}
                checked={current.type === 'CodePool' && current.syncStock}
                disabled={current.type !== 'CodePool' || saveMutation.isPending}
                ariaLabel={t('merchant.digital.syncLabel')}
                onCheckedChange={(next) => update({ syncStock: next })}
              />
            </div>

            {current.type !== 'None' ? (
              <div className="space-y-1">
                <label htmlFor={noteId} className="block text-label text-foreground">
                  {t('merchant.digital.noteLabel')}
                </label>
                <Textarea
                  id={noteId}
                  rows={2}
                  maxLength={DIGITAL_NOTE_MAX}
                  value={current.note}
                  disabled={saveMutation.isPending}
                  onChange={(event) => update({ note: event.target.value })}
                />
                {/* §7.1 — the cap is stated once, with the amount grouped («۱,۰۰۰»). */}
                <p className="text-caption text-muted-foreground">{t('merchantB.digital.noteHelper')}</p>
                {/* §7.1 — the counter sits under the field so the cap is visible before it blocks typing. */}
                <p data-testid="digital-note-counter" className="tabular-nums text-caption text-muted-foreground">
                  {t('merchantB.digital.noteCounter', {
                    count: formatNumber(current.note.length, lang),
                    max: formatNumber(DIGITAL_NOTE_MAX, lang),
                  })}
                </p>
              </div>
            ) : null}

            {/* §7.1 — one primary save path. The product form's footer owns the primary
                affordance; this section's save stays a secondary outline action and says
                out loud that it writes a different resource. */}
            <Button
              type="button"
              variant="outline"
              className="w-full"
              data-testid="digital-save"
              disabled={!dirty || saveMutation.isPending}
              onClick={handleSave}
            >
              {saveMutation.isPending ? t('merchant.digital.saving') : t('merchant.digital.save')}
            </Button>
            <p className="text-caption text-muted-foreground">{t('merchantB.digital.saveHint')}</p>

            {saveError ? (
              <p role="status" className="text-caption text-destructive-soft-foreground">
                {t(saveError)}
              </p>
            ) : null}
            {saved && !saveError ? (
              <p role="status" className="text-caption text-success-foreground">
                {t('merchant.digital.saved')}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
