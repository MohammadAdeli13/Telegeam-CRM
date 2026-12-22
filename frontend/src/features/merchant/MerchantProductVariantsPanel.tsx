import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { problemMessage } from '@/shared/api/client';
import { apiClient } from '@/shared/api/client';
// v0.7.0 variant copy — lazy bundle. Imported here so the sheet keeps working when it
// is the first surface opened in a session (it is its own chunk, `ENTRY_MAX` untouched).
import '@/shared/lib/i18n-v070-variants';
import '@/shared/lib/i18n-v090-axis1';
import '@/shared/lib/i18n-v090-axis2';
import '@/shared/lib/i18n-v100-taxonomy';
import { cn } from '@/shared/lib/cn';
import { formatMoney, formatNumber, getCurrencyUnit, toNumber } from '@/shared/lib/format';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { MoneyInput } from '@/shared/ui/money-input';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import { Switch } from '@/shared/ui/switch';
import type { components } from '@/types/api';

type ProductVariantDto = components['schemas']['ProductVariantDto'];
type ProductImageDto = components['schemas']['ProductImageDto'];
type UpsertProductVariantRequest = components['schemas']['UpsertProductVariantRequest'];

const VariantDigitalDeliverySheetContent = lazy(
  () => import('@/features/merchant/digital/VariantDigitalDeliverySheetContent'),
);
const VariantBulkBuilder = lazy(() => import('@/features/merchant/VariantBulkBuilder').then((module) => ({ default: module.VariantBulkBuilder })));

type ProductVariantOptionRequest = components['schemas']['ProductVariantOptionRequest'];
/** §3.2 — server-enforced ceilings, mirrored so the UI can stop before the round trip. */
const MAX_VARIANTS = 100;
const MAX_OPTIONS = 5;

interface OptionDraft {
  /** Stable list key only; never sent. */
  key: string;
  name: string;
  value: string;
  attributeCode?: string | null;
  optionValueCode?: string | null;
  optionCode?: string | null;
  presetOptions?: Array<{ code: string; labelFa: string }>;
  unitCode?: string | null;
  sortOrder?: number | null;
}

interface VariantDraft {
  label: string;
  sku: string;
  price: string;
  compareAtPrice: string;
  costPrice: string;
  stock: string;
  isActive: boolean;
  imageId: string | null;
  options: OptionDraft[];
}

let optionSeq = 0;

function emptyOption(): OptionDraft {
  optionSeq += 1;
  return { key: `opt-${optionSeq}`, name: '', value: '' };
}

function normalizeNumericDraft(value: string): string {
  const ascii = value.replace(/[۰-۹٠-٩]/gu, (digit) => {
    const persian = '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit);
    const arabic = '٠١٢٣٤٥٦٧٨٩'.indexOf(digit);
    return String(persian >= 0 ? persian : arabic);
  });
  return ascii.replace(/[٬،,]/gu, '').replace(/\s/gu, '').replace(/[٫]/gu, '.').replace(/[−–—]/gu, '-');
}

function emptyDraft(): VariantDraft {
  return {
    label: '',
    sku: '',
    price: '',
    compareAtPrice: '',
    costPrice: '',
    stock: '0',
    isActive: true,
    imageId: null,
    options: [emptyOption()],
  };
}

function draftFromVariant(variant: ProductVariantDto): VariantDraft {
  return {
    label: variant.label ?? '',
    sku: variant.sku ?? '',
    price: variant.price === null || variant.price === undefined ? '' : String(toNumber(variant.price)),
    compareAtPrice:
      variant.compareAtPrice === null || variant.compareAtPrice === undefined
        ? ''
        : String(toNumber(variant.compareAtPrice)),
    costPrice:
      variant.costPrice === null || variant.costPrice === undefined
        ? ''
        : String(toNumber(variant.costPrice)),
    stock: String(Math.max(0, Math.trunc(toNumber(variant.stock)))),
    isActive: variant.isActive !== false,
    imageId: variant.imageId ?? null,
    options:
      (variant.options ?? []).map((option) => {
        optionSeq += 1;
        return {
          key: `opt-${optionSeq}`,
          name: option.name ?? '',
          value: option.value ?? '',
          attributeCode: option.attributeCode ?? null,
          optionValueCode: option.optionValueCode ?? null,
          optionCode: option.optionValueCode ?? null,
          unitCode: option.unitCode ?? null,
          sortOrder:
            option.sortOrder === undefined || option.sortOrder === null
              ? null
              : Number(option.sortOrder),
        };
      }) ?? [],
  };
}

function optionsForBody(options: OptionDraft[], presetAxes: boolean): ProductVariantOptionRequest[] {
  return options
    .map((option, index) => {
      const base = {
        name: option.name.trim(),
        value: option.value.trim(),
        attributeCode: option.attributeCode ?? null,
        optionValueCode: option.optionValueCode ?? null,
        unitCode: option.unitCode ?? null,
        sortOrder: index,
      } satisfies ProductVariantOptionRequest;
      return {
        ...base,
        ...(presetAxes && option.attributeCode && option.optionCode
          ? { attributeCode: option.attributeCode, optionCode: option.optionCode }
          : {}),
      };
    })
    .filter((option) => option.name.length > 0 && option.value.length > 0);
}

/** 「Red / L」 — the row caption, built from the options the merchant authored. */
function variantCaption(variant: ProductVariantDto): string {
  const pairs = (variant.options ?? [])
    .map((option) => option.value?.trim())
    .filter((value): value is string => Boolean(value));
  if (pairs.length > 0) {
    return pairs.join(' / ');
  }
  return variant.label?.trim() ?? '';
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-caption text-destructive" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1 text-caption text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function MerchantProductVariantsPanel({
  tenantKey,
  currency,
  productId,
  open,
  onClose,
}: {
  tenantKey: string;
  currency: string;
  productId: string;
  open: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = i18n.language.startsWith('fa') ? 'fa' : 'en';

  const variantsKey = useMemo(
    () => ['merchant', tenantKey, 'product-variants', productId] as const,
    [tenantKey, productId],
  );

  const [editingId, setEditingId] = useState<string | null>(null);
  // A product with zero variants has no row to edit, so the form needs its own open flag:
  // without it `startCreate` (editingId stays null) could never reveal the form.
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<VariantDraft>(emptyDraft);
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({});
  const [priceOverridden, setPriceOverridden] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [presetLoading, setPresetLoading] = useState(false);
  const [singlePresetUsed, setSinglePresetUsed] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProductVariantDto | null>(null);
  const [adjustId, setAdjustId] = useState<string | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [digitalVariant, setDigitalVariant] = useState<ProductVariantDto | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const list = useQuery({
    queryKey: variantsKey,
    enabled: open,
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products/{id}/variants', {
        params: { path: { id: productId } },
      });
      if (error || !data) {
        throw error ?? new Error('variants_list_failed');
      }
      return data;
    },
  });

  const variants = list.data ?? [];
  const atCap = variants.length >= MAX_VARIANTS;

  // §3.3 — the variant image picker points at one of the product's existing images.
  const imagesQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'product-images', productId],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await apiClient.GET(
        '/api/v1/merchant/products/{productId}/images',
        { params: { path: { productId } } },
      );
      if (error || !data) {
        throw error ?? new Error('variant_images_failed');
      }
      return data;
    },
  });
  const productImages: ProductImageDto[] = imagesQuery.data ?? [];

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: variantsKey });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'kpi-products'] });
  };

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setCreating(false);
      setDraft(emptyDraft());
      setDraftErrors({});
      setSinglePresetUsed(false);
      setServerError(null);
      setDeleteTarget(null);
      setAdjustId(null);
    }
  }, [open]);

  const loadSinglePresetAxes = async () => {
    setPresetLoading(true);
    setServerError(null);
    try {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products/{id}/variants/preset-axes', { params: { path: { id: productId } } });
      if (error || !data) throw error ?? new Error('preset_axes_failed');
      if (data.axes.length === 0) {
        setServerError(t('taxonomy.presetUnavailable'));
        setSinglePresetUsed(false);
        return;
      }
      setDraft((current) => ({
        ...current,
        options: data.axes.map((axis) => {
          optionSeq += 1;
          const first = axis.options[0];
          return { key: `opt-${optionSeq}`, name: axis.titleFa, value: first?.labelFa ?? '', attributeCode: axis.attributeCode, optionCode: first?.code ?? null, unitCode: axis.unitCode, presetOptions: axis.options.map(({ code, labelFa }) => ({ code, labelFa })) };
        }),
      }));
      setSinglePresetUsed(true);
    } catch {
      setServerError(t('taxonomy.presetError'));
    } finally {
      setPresetLoading(false);
    }
  };

  const startCreate = () => {
    if (atCap) {
      return;
    }
    setEditingId(null);
    setCreating(true);
    setSinglePresetUsed(false);
    setDraft(emptyDraft());
    setPriceOverridden(false);
    setDraftErrors({});
    setServerError(null);
  };

  const startEdit = (variant: ProductVariantDto) => {
    setEditingId(variant.id);
    setCreating(false);
    setSinglePresetUsed(false);
    setDraft(draftFromVariant(variant));
    setPriceOverridden(variant.price !== null && variant.price !== undefined);
    setDraftErrors({});
    setServerError(null);
  };

  const saveMutation = useMutation({
    mutationFn: async (body: UpsertProductVariantRequest) => {
      if (editingId) {
        const { data, error } = await apiClient.PATCH(
          '/api/v1/merchant/products/{id}/variants/{variantId}',
          { params: { path: { id: productId, variantId: editingId } }, body },
        );
        if (error || !data) {
          throw error ?? new Error('variant_update_failed');
        }
        return data;
      }
      const { data, error } = await apiClient.POST('/api/v1/merchant/products/{id}/variants', {
        params: { path: { id: productId } },
        body,
      });
      if (error || !data) {
        throw error ?? new Error('variant_create_failed');
      }
      return data;
    },
    onSuccess: (saved) => {
      invalidate();
      setAnnouncement(t('variants.saved', { defaultValue: variantCaption(saved) }));
      startCreate();
    },
    onError: (error) => {
      setServerError(problemMessage(error, t));
    },
  });

  const activateMutation = useMutation({
    mutationFn: async ({ id, activate }: { id: string; activate: boolean }) => {
      const { data, error } = await apiClient.POST(
        activate
          ? '/api/v1/merchant/products/{id}/variants/{variantId}/activate'
          : '/api/v1/merchant/products/{id}/variants/{variantId}/deactivate',
        { params: { path: { id: productId, variantId: id } } },
      );
      if (error || !data) {
        throw error ?? new Error('variant_activation_failed');
      }
      return data;
    },
    onSuccess: () => {
      invalidate();
      setServerError(null);
    },
    onError: (error) => {
      setServerError(problemMessage(error, t));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await apiClient.DELETE(
        '/api/v1/merchant/products/{id}/variants/{variantId}',
        { params: { path: { id: productId, variantId: id } } },
      );
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      invalidate();
      setDeleteTarget(null);
      if (editingId) {
        startCreate();
      }
    },
    onError: (error) => {
      setDeleteTarget(null);
      setServerError(problemMessage(error, t));
    },
  });

  const reorderMutation = useMutation({
    mutationFn: async (variantIds: string[]) => {
      const { data, error } = await apiClient.POST(
        '/api/v1/merchant/products/{id}/variants/reorder',
        { params: { path: { id: productId } }, body: { variantIds } },
      );
      if (error || !data) {
        throw error ?? new Error('variant_reorder_failed');
      }
      return data;
    },
    onSuccess: () => {
      invalidate();
      setServerError(null);
    },
    onError: (error) => {
      setServerError(problemMessage(error, t, 'variants.reorderFailed'));
    },
  });

  const stockMutation = useMutation({
    mutationFn: async ({ id, delta, reason }: { id: string; delta: number; reason: string }) => {
      const { data, error } = await apiClient.POST(
        '/api/v1/merchant/products/{id}/variants/{variantId}/stock-adjust',
        { params: { path: { id: productId, variantId: id } }, body: { delta, reason } },
      );
      if (error || !data) {
        throw error ?? new Error('variant_stock_failed');
      }
      return data;
    },
    onSuccess: () => {
      invalidate();
      setAdjustId(null);
      setAdjustDelta('');
      setAdjustReason('');
      setAnnouncement(t('variants.stockAdjusted'));
    },
    onError: (error) => {
      setServerError(problemMessage(error, t));
    },
  });

  const moveVariant = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= variants.length) {
      return;
    }
    const ids = variants.map((variant) => variant.id);
    const [moved] = ids.splice(index, 1);
    if (!moved) {
      return;
    }
    ids.splice(target, 0, moved);
    reorderMutation.mutate(ids);
  };

  const validateDraft = (): UpsertProductVariantRequest | null => {
    const next: Record<string, string> = {};
    const usePresetAxes = !editingId && singlePresetUsed && draft.options.every((option) => Boolean(option.attributeCode && option.optionCode));
    const options = optionsForBody(draft.options, usePresetAxes);
    const price = draft.price.trim().length > 0 ? toNumber(normalizeNumericDraft(draft.price), Number.NaN) : null;
    const stock = Math.trunc(toNumber(normalizeNumericDraft(draft.stock), Number.NaN));

    if (priceOverridden && (price === null || !Number.isFinite(price) || price < 0)) {
      next.price = t('merchant.catalog.validationPrice');
    }
    if (!Number.isFinite(stock) || stock < 0) {
      next.stock = t('merchant.catalog.validationDelta');
    }
    if (draft.compareAtPrice.trim().length > 0) {
      const compareAt = toNumber(draft.compareAtPrice, Number.NaN);
      if (!Number.isFinite(compareAt) || (price !== null && compareAt <= price)) {
        next.compareAtPrice = t('variants.compareAtInvalid');
      }
    }
    if (draft.label.trim().length === 0 && options.length === 0) {
      next.label = t('variants.labelRequired');
    }
    if (draft.options.length > MAX_OPTIONS) {
      next.options = t('variants.optionLimit', {
        max: formatNumber(MAX_OPTIONS, lang, { useGrouping: false }),
      });
    }
    const seen = new Set<string>();
    for (const option of options) {
      const key = `${option.name.trim().toLowerCase()}|${option.value.trim().toLowerCase()}`;
      if (seen.has(key)) {
        next.options = t('variants.duplicateOption');
        break;
      }
      seen.add(key);
    }

    setDraftErrors(next);
    if (Object.keys(next).length > 0) {
      return null;
    }

    return {
      price: priceOverridden && draft.price.trim().length > 0 ? price : null,
      stock,
      label: draft.label.trim().length > 0 ? draft.label.trim() : null,
      sku: draft.sku.trim().length > 0 ? draft.sku.trim() : null,
      compareAtPrice: draft.compareAtPrice.trim().length > 0 ? toNumber(draft.compareAtPrice) : null,
      clearCompareAtPrice: draft.compareAtPrice.trim().length === 0,
      costPrice: draft.costPrice.trim().length > 0 ? toNumber(draft.costPrice) : null,
      clearCostPrice: draft.costPrice.trim().length === 0,
      isActive: draft.isActive,
      sortOrder: editingId
        ? (variants.find((variant) => variant.id === editingId)?.sortOrder ?? null)
        : variants.length,
      imageId: draft.imageId,
      clearImage: draft.imageId === null,
      options,
      ...(usePresetAxes ? { presetAxes: true } : {}),
    };
  };

  const submitDraft = () => {
    setServerError(null);
    if (!editingId && atCap) {
      return;
    }
    const body = validateDraft();
    if (body) {
      saveMutation.mutate(body);
    }
  };

  // The wire code (`IRT`/`IRR`/`USD`/`EUR`) is what the API speaks; the merchant
  // only ever reads the localized unit («تومان» / «Toman»), never the code.
  const stockCurrencyUnit = getCurrencyUnit(currency, lang);

  return (
    <>
      <BottomSheet
        open={open}
        onClose={onClose}
        title={t('variants.sectionTitle')}
        description={t('variants.count', {
          count: formatNumber(variants.length, lang, { useGrouping: false }),
          max: formatNumber(MAX_VARIANTS, lang, { useGrouping: false }),
        })}
        size="tall"
      >
        <p aria-live="polite" className="sr-only">
          {announcement}
        </p>

        {serverError ? (
          <p role="alert" className="mb-3 text-caption text-destructive">
            {serverError}
          </p>
        ) : null}

        {list.isPending ? (
          <LoadingState rows={3} />
        ) : list.isError ? (
          <ErrorState
            message={problemMessage(list.error, t, 'variants.loadFailed')}
            onRetry={() => void list.refetch()}
          />
        ) : variants.length === 0 && editingId === null && !creating && draft.label === '' ? (
          <EmptyState
            title={t('variants.empty')}
            description={t('variants.sectionDescription')}
            action={
              <Button type="button" onClick={startCreate}>
                {t('variants.add')}
              </Button>
            }
          />
        ) : null}

        {variants.length > 0 ? (
          <div className="mb-3 flex justify-end">
            <Button type="button" variant="outline" className="min-h-11" disabled={atCap} onClick={() => setBulkOpen(true)}>{t('variants.bulkOpen')}</Button>
          </div>
        ) : null}
        {variants.length > 0 ? (
          <ul className="mb-4 space-y-2">
            {variants.map((variant, index) => {
              const caption = variantCaption(variant) || variant.label || '—';
              const isAdjusting = adjustId === variant.id;
              return (
                <li
                  key={variant.id}
                  className="rounded-lg border border-border bg-card p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-body font-semibold text-foreground">{caption}</p>
                      <p className="mt-0.5 text-caption tabular-nums text-muted-foreground">
                        <bdi>
                          {formatMoney(variant.effectivePrice, currency, lang)}
                          {' · '}
                          {t('variants.stock')}:{' '}
                          {formatNumber(variant.stock, lang, { useGrouping: false })}
                        </bdi>
                      </p>
                      {variant.sku ? (
                        <p dir="ltr" className="mt-0.5 text-caption text-muted-foreground">
                          {variant.sku}
                        </p>
                      ) : null}
                      <p className="mt-1 text-caption">
                        <span
                          className={cn(
                            'inline-flex rounded-full px-2 py-0.5',
                            variant.isActive
                              ? 'bg-success-soft text-success-foreground'
                              : 'bg-muted text-muted-foreground',
                          )}
                        >
                          {variant.isActive ? t('variants.activeLabel') : t('common.inactive')}
                        </span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11 min-w-11"
                        aria-label={`${t('variants.moveUp')} — ${caption}`}
                        disabled={index === 0 || reorderMutation.isPending}
                        onClick={() => moveVariant(index, -1)}
                      >
                        ↑
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11 min-w-11"
                        aria-label={`${t('variants.moveDown')} — ${caption}`}
                        disabled={index === variants.length - 1 || reorderMutation.isPending}
                        onClick={() => moveVariant(index, 1)}
                      >
                        ↓
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        onClick={() => startEdit(variant)}
                      >
                        {t('variants.edit')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11"
                        disabled={activateMutation.isPending}
                        onClick={() =>
                          activateMutation.mutate({ id: variant.id, activate: !variant.isActive })
                        }
                      >
                        {variant.isActive ? t('variants.deactivate') : t('variants.activate')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        onClick={() => setDigitalVariant(variant)}
                      >
                        {t('variants.digitalManage')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11"
                        disabled={variant.syncStockWithCodePool === true}
                        aria-describedby={
                          variant.syncStockWithCodePool === true
                            ? `variant-stock-managed-${variant.id}`
                            : undefined
                        }
                        onClick={() => {
                          if (variant.syncStockWithCodePool === true) {
                            setServerError(t('variants.stockManagedByCodePool'));
                            return;
                          }
                          setAdjustId(isAdjusting ? null : variant.id);
                          setAdjustDelta('');
                          setAdjustReason('');
                        }}
                      >
                        {t('variants.stockAdjust')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11 text-destructive"
                        onClick={() => setDeleteTarget(variant)}
                      >
                        {t('variants.delete')}
                      </Button>
                    </div>
                  </div>

                  {variant.syncStockWithCodePool === true ? (
                    <p
                      id={`variant-stock-managed-${variant.id}`}
                      className="mt-2 text-caption text-muted-foreground"
                      role="note"
                    >
                      {t('variants.stockManagedByCodePool')}
                    </p>
                  ) : null}
                  {isAdjusting ? (
                    <div className="mt-3 space-y-2 border-t border-border pt-3">
                      <Field id={`variant-delta-${variant.id}`} label={t('variants.delta')}>
                        <Input
                          id={`variant-delta-${variant.id}`}
                          dir="ltr"
                          inputMode="numeric"
                          value={adjustDelta}
                          onChange={(event) => setAdjustDelta(event.target.value)}
                        />
                      </Field>
                      <Field id={`variant-reason-${variant.id}`} label={t('variants.reason')}>
                        <Input
                          id={`variant-reason-${variant.id}`}
                          maxLength={500}
                          placeholder={t('variants.reasonPlaceholder')}
                          value={adjustReason}
                          onChange={(event) => setAdjustReason(event.target.value)}
                        />
                      </Field>
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-11 w-full"
                        disabled={
                          variant.syncStockWithCodePool === true ||
                          stockMutation.isPending ||
                          Math.trunc(toNumber(adjustDelta, Number.NaN)) === 0 ||
                          adjustReason.trim().length === 0
                        }
                        onClick={() => {
                          if (variant.syncStockWithCodePool === true) {
                            setServerError(t('variants.stockManagedByCodePool'));
                            return;
                          }
                          stockMutation.mutate({
                            id: variant.id,
                            delta: Math.trunc(toNumber(adjustDelta)),
                            reason: adjustReason.trim(),
                          });
                        }}
                      >
                        {t('variants.apply')}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        {atCap ? (
          <p className="mb-3 text-caption text-muted-foreground">
            {t('errors.variant_limit_exceeded')}
          </p>
        ) : null}

        {editingId !== null || (!atCap && (creating || variants.length > 0)) ? (
          <section className="space-y-3 rounded-lg border border-border bg-card p-3">
            <h3 className="text-section-title text-foreground">
              {editingId ? t('variants.edit') : t('variants.new')}
            </h3>

            <Field
              id="variant-label"
              label={t('variants.label')}
              error={draftErrors.label ?? null}
              hint={t('variants.labelPlaceholder')}
            >
              <Input
                id="variant-label"
                maxLength={120}
                value={draft.label}
                aria-invalid={Boolean(draftErrors.label)}
                onChange={(event) => setDraft({ ...draft, label: event.target.value })}
              />
            </Field>

            <div className="flex flex-wrap gap-2">
              <Button type="button" variant={!priceOverridden ? 'default' : 'outline'} className="min-h-11" aria-pressed={!priceOverridden} onClick={() => { setPriceOverridden(false); setDraft({ ...draft, price: '' }); }}>{t('variants.inheritPrice')}</Button>
              <Button type="button" variant={priceOverridden ? 'default' : 'outline'} className="min-h-11" aria-pressed={priceOverridden} onClick={() => setPriceOverridden(true)}>{t('variants.customPrice')}</Button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {priceOverridden ? <Field id="variant-price" label={`${t('variants.price')} (${stockCurrencyUnit})`} error={draftErrors.price ?? null}>
                <MoneyInput id="variant-price" currency={currency} value={draft.price} onChange={(raw) => setDraft({ ...draft, price: raw })} aria-invalid={Boolean(draftErrors.price)} />
              </Field> : <p role="status" className="self-end text-caption text-muted-foreground">{t('variants.inheritPrice')}</p>}
              <Field id="variant-stock" label={t('variants.stock')} error={draftErrors.stock ?? null}>
                <Input
                  id="variant-stock"
                  dir="ltr"
                  inputMode="numeric"
                  value={draft.stock}
                  aria-invalid={Boolean(draftErrors.stock)}
                  onChange={(event) => setDraft({ ...draft, stock: event.target.value })}
                />
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Field
                id="variant-compare-at"
                label={t('variants.compareAt')}
                error={draftErrors.compareAtPrice ?? null}
              >
                <MoneyInput
                  id="variant-compare-at"
                  currency={currency}
                  value={draft.compareAtPrice}
                  onChange={(raw) => setDraft({ ...draft, compareAtPrice: raw })}
                  aria-invalid={Boolean(draftErrors.compareAtPrice)}
                />
              </Field>
              <Field id="variant-cost-price" label={t('variants.costPrice')}>
                <MoneyInput
                  id="variant-cost-price"
                  currency={currency}
                  value={draft.costPrice}
                  onChange={(raw) => setDraft({ ...draft, costPrice: raw })}
                />
              </Field>
            </div>

            <Field id="variant-sku" label={t('variants.sku')}>
              <Input
                id="variant-sku"
                dir="ltr"
                maxLength={64}
                autoComplete="off"
                value={draft.sku}
                onChange={(event) => setDraft({ ...draft, sku: event.target.value })}
              />
            </Field>

            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="variant-active" className="mb-0">
                {t('variants.activeLabel')}
              </Label>
              <Switch
                id="variant-active"
                checked={draft.isActive}
                onCheckedChange={(next) => setDraft({ ...draft, isActive: next })}
                ariaLabel={t('variants.activeLabel')}
              />
            </div>

            <fieldset className="space-y-2">
              <legend className="mb-1.5 text-caption font-medium text-muted-foreground">
                {t('variants.image')}
              </legend>
              {imagesQuery.isError ? (
                <p className="text-caption text-destructive">{t('variants.loadFailed')}</p>
              ) : (
                <div className="flex flex-wrap gap-2" role="radiogroup">
                  {[
                    { id: null as string | null, url: null as string | null, label: t('variants.imageNone') },
                    ...productImages.map((image, index) => ({
                      id: image.id,
                      url: image.url,
                      label:
                        image.altText?.trim() ||
                        `${t('variants.image')} ${formatNumber(index + 1, lang, { useGrouping: false })}`,
                    })),
                  ].map((choice) => (
                    <button
                      key={choice.id ?? 'none'}
                      type="button"
                      role="radio"
                      aria-checked={draft.imageId === choice.id}
                      onClick={() => setDraft({ ...draft, imageId: choice.id })}
                      className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-2 text-caption ${draft.imageId === choice.id ? 'border-primary' : 'border-border'}`}
                    >
                      {choice.url ? (
                        <img src={choice.url} alt="" className="h-8 w-8 rounded object-cover" />
                      ) : null}
                      {choice.label}
                    </button>
                  ))}
                </div>
              )}
            </fieldset>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <Label className="mb-0">{t('variants.optionsTitle')}</Label>
                <span className="text-caption text-muted-foreground">
                  {t('variants.optionLimit', {
                    max: formatNumber(MAX_OPTIONS, lang, { useGrouping: false }),
                  })}
                </span>
              </div>
              {draftErrors.options ? (
                <p className="mb-2 text-caption text-destructive" role="alert">
                  {draftErrors.options}
                </p>
              ) : null}
              <ul className="space-y-2">
                {draft.options.map((option, index) => (
                  <li key={option.key} className="flex items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <Label htmlFor={`variant-option-name-${option.key}`}>
                        {t('variants.optionName')}
                      </Label>
                      <Input
                        id={`variant-option-name-${option.key}`}
                        maxLength={60}
                        placeholder={t('variants.optionNamePlaceholder')}
                        value={option.name}
                        onChange={(event) => {
                          const nextName = event.target.value;
                          setDraft((current) => ({
                            ...current,
                            options: current.options.map((row) => row.key === option.key
                              ? { ...row, name: nextName, attributeCode: null, optionCode: null, presetOptions: undefined, unitCode: null }
                              : row),
                          }));
                        }}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <Label htmlFor={`variant-option-value-${option.key}`}>
                        {t('variants.optionValue')}
                      </Label>
                      <Input
                        id={`variant-option-value-${option.key}`}
                        maxLength={60}
                        placeholder={t('variants.optionValuePlaceholder')}
                        value={option.value}
                        onChange={(event) => {
                          const nextValue = event.target.value;
                          const options = draft.options.map((row, rowIndex) => {
                          if (rowIndex !== index) return row;
                          const selected = row.presetOptions?.find((item) => item.labelFa === nextValue);
                          return row.presetOptions
                            ? { ...row, value: nextValue, optionCode: selected?.code ?? null }
                            : { ...row, value: nextValue };
                          });
                          setDraft({ ...draft, options });
                        }}
                      />
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-11 min-w-11"
                      aria-label={`${t('variants.removeOption')} — ${option.name || t('variants.optionName')}`}
                      disabled={draft.options.length === 1}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          options: draft.options.filter((row) => row.key !== option.key),
                        })
                      }
                    >
                      ×
                    </Button>
                  </li>
                ))}
              </ul>
              <Button type="button" variant="outline" className="mb-2 min-h-11" disabled={presetLoading || Boolean(editingId)} onClick={() => void loadSinglePresetAxes()}>{presetLoading ? t('common.loading') : t('taxonomy.singlePreset')}</Button>
              <Button type="button" variant="outline" size="sm" className="mt-2 min-h-11" disabled={draft.options.length >= MAX_OPTIONS}
                onClick={() => setDraft({ ...draft, options: [...draft.options, emptyOption()] })}
              >
                {t('variants.addOption')}
              </Button>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                className="min-h-11 flex-1"
                disabled={saveMutation.isPending || (!editingId && atCap)}
                onClick={submitDraft}
              >
                {saveMutation.isPending ? t('app.saving') : t('variants.save')}
              </Button>
              {editingId && !atCap ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={startCreate}
                >
                  {t('variants.new')}
                </Button>
              ) : null}
            </div>
          </section>
        ) : atCap ? null : (
          <Button type="button" className="min-h-11 w-full" onClick={startCreate}>
            {t('variants.add')}
          </Button>
        )}
      </BottomSheet>

      {bulkOpen ? <Suspense fallback={<p role="status" className="px-4 py-3 text-caption text-muted-foreground">{t('common.loading')}</p>}><VariantBulkBuilder open productId={productId} tenantKey={tenantKey} existingCount={variants.length} onClose={() => setBulkOpen(false)} onCreated={(count) => setAnnouncement(t('variants.bulkCreated', { count: formatNumber(count, lang, { useGrouping: false }) }))} /></Suspense> : null}
      {digitalVariant ? (
        <Suspense
          fallback={
            <p role="status" className="px-4 py-3 text-caption text-muted-foreground">
              {t('common.loading')}
            </p>
          }
        >
          <VariantDigitalDeliverySheetContent
            tenantKey={tenantKey}
            productId={productId}
            variantId={digitalVariant.id}
            onClose={() => setDigitalVariant(null)}
          />
        </Suspense>
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={t('variants.deleteTitle')}
        description={t('variants.deleteBody')}
        confirmLabel={t('variants.deleteConfirm')}
        busy={deleteMutation.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) {
            deleteMutation.mutate(deleteTarget.id);
          }
        }}
      />
    </>
  );
}

export default MerchantProductVariantsPanel;
