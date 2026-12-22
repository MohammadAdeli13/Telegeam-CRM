import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { formatNumber, toLatinDigits, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n-v090-axis2';
import '@/shared/lib/i18n-v100-taxonomy';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import type { components } from '@/types/api';

type CreateVariant = components['schemas']['CreateProductVariantRequest'];
type PresetAxis = components['schemas']['PresetAxisDto'];
type OptionDraft = { name: string; rawValues: string; presetAxis?: PresetAxis };
const MAX_VARIANTS = 100;
const splitValues = (raw: string) => [...new Set(raw.split(/[\n,،;；]+/u).map((value) => value.trim()).filter(Boolean))];

function buildBoundedVariantMatrix(dimensions: Array<{ values: string[] }>, existingCount: number) {
  let cardinality = dimensions.length > 0 ? 1 : 0;
  for (const dimension of dimensions) {
    if (dimension.values.length === 0) {
      cardinality = 0;
      break;
    }
    if (cardinality > Math.floor((MAX_VARIANTS + 1) / dimension.values.length)) {
      cardinality = MAX_VARIANTS + 1;
      break;
    }
    cardinality = Math.min(MAX_VARIANTS + 1, cardinality * dimension.values.length);
  }

  const combinations: string[][] = [];
  const values: string[] = [];
  const generate = (dimensionIndex: number) => {
    if (combinations.length === MAX_VARIANTS) return;
    if (dimensionIndex === dimensions.length) {
      combinations.push([...values]);
      return;
    }
    for (const value of dimensions[dimensionIndex]?.values ?? []) {
      values.push(value);
      generate(dimensionIndex + 1);
      values.pop();
      if (combinations.length === MAX_VARIANTS) return;
    }
  };
  if (dimensions.length > 0) generate(0);

  return {
    combinations,
    cardinality,
    exceedsLimit: cardinality > MAX_VARIANTS - existingCount,
  };
}
function codeOf(error: unknown): string {
  if (typeof error !== 'object' || error === null) return '';
  const candidate = error as { code?: unknown; detail?: unknown; message?: unknown };
  const text = [candidate.code, candidate.detail, candidate.message].filter((part): part is string => typeof part === 'string').join(' ');
  return ['duplicate_variant_options', 'sku_taken', 'variant_limit_exceeded', 'validation_error'].find((code) => text.includes(code)) ?? '';
}
function normalizeNumber(value: string): string {
  return toLatinDigits(value)
    .replace(/[\u066c\u060c,\s]/gu, '')
    .replace(/[\u066b]/gu, '.')
    .replace(/[−–]/gu, '-');
}
export function VariantBulkBuilder({ open, productId, tenantKey, existingCount, onClose, onCreated }: {
  open: boolean; productId: string; tenantKey: string; existingCount: number; onClose: () => void; onCreated: (count: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const [options, setOptions] = useState<OptionDraft[]>([{ name: '', rawValues: '' }]);
  const [stock, setStock] = useState('0');
  const [price, setPrice] = useState('');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [presetLoading, setPresetLoading] = useState(false);
  const [presetAxesUsed, setPresetAxesUsed] = useState(false);
  const loadPresetAxes = async () => {
    setErrorKey(null);
    setPresetLoading(true);
    try {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products/{id}/variants/preset-axes', { params: { path: { id: productId } } });
      if (error || !data) throw error ?? new Error('preset_axes_failed');
      if (data.axes.length === 0) {
        setErrorKey('taxonomy.presetUnavailable');
        setPresetAxesUsed(false);
        return;
      }
      setOptions(data.axes.map((axis) => ({ name: axis.titleFa, rawValues: axis.options.map((option) => option.labelFa).join(', '), presetAxis: axis })));
      setPresetAxesUsed(true);
    } catch {
      setErrorKey('taxonomy.presetError');
    } finally {
      setPresetLoading(false);
    }
  };
  const dimensions = useMemo(
    () => options.map((option) => ({ name: option.name.trim(), values: splitValues(option.rawValues), presetAxis: option.presetAxis })).filter((item) => item.name && item.values.length > 0),
    [options],
  );
  const { combinations: matrix, cardinality, exceedsLimit } = useMemo(
    () => buildBoundedVariantMatrix(dimensions, existingCount),
    [dimensions, existingCount],
  );
  const mutation = useMutation({
    mutationFn: async ({ variants, presetAxes }: { variants: CreateVariant[]; presetAxes: boolean }) => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/products/{id}/variants/bulk', { params: { path: { id: productId } }, body: { variants, ...(presetAxes ? { presetAxes: true } : {}) } });
      if (error || !data) throw error ?? new Error('variant_bulk_failed');
      return data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'product-variants', productId] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
      onCreated(matrix.length);
      onClose();
    },
    onError: (failure) => {
      const code = codeOf(failure);
      setErrorKey(code === 'duplicate_variant_options' ? 'variants.bulkErrorDuplicate' : code === 'sku_taken' ? 'variants.bulkErrorSku' : code === 'variant_limit_exceeded' ? 'variants.bulkErrorLimit' : code === 'validation_error' ? 'variants.bulkErrorValidation' : 'variants.bulkErrorGeneric');
    },
  });
  const create = () => {
    setErrorKey(null);
    const priceValue = price.trim().length > 0 ? toNumber(normalizeNumber(price), Number.NaN) : null;
    const stockValue = Math.trunc(toNumber(normalizeNumber(stock), Number.NaN));
    if (!matrix.length || exceedsLimit || !Number.isInteger(stockValue) || stockValue < 0 || (priceValue !== null && (!Number.isFinite(priceValue) || priceValue < 0))) return;
    const variants: CreateVariant[] = matrix.map((values, index) => ({ label: values.join(' / '), price: priceValue, stock: stockValue, isActive: true, sortOrder: existingCount + index, options: dimensions.map((dimension, optionIndex) => {
      const draft = options.find((item) => item.presetAxis === dimension.presetAxis && item.name.trim() === dimension.name);
      const selected = values[optionIndex] ?? '';
      const code = draft?.presetAxis?.options.find((item) => item.labelFa === selected)?.code;
      return { name: dimension.name, value: selected, sortOrder: optionIndex, ...(presetAxesUsed && draft?.presetAxis && code ? { attributeCode: draft.presetAxis.attributeCode, optionCode: code } : {}) };
    }) }));
    mutation.mutate({ variants, presetAxes: presetAxesUsed });
  };
  return <BottomSheet open={open} onClose={onClose} title={t('variants.bulkTitle')} size="tall"><div className="space-y-3">
    <Button type="button" variant="outline" className="min-h-11 w-full" disabled={presetLoading || mutation.isPending} onClick={() => void loadPresetAxes()}>{presetLoading ? t('common.loading') : t('taxonomy.standardAxes')}</Button>
    {options.map((option, index) => <fieldset key={index} className="space-y-2 rounded-control border border-border p-3"><legend className="text-label text-foreground">{t('variants.bulkOptionName')} {formatNumber(index + 1, lang, { useGrouping: false })}</legend><div><Label htmlFor={`bulk-name-${index}`}>{t('variants.bulkOptionName')}</Label><Input id={`bulk-name-${index}`} value={option.name} onChange={(event) => { setPresetAxesUsed(false); setOptions((current) => current.map((row, rowIndex) => rowIndex === index ? { name: event.target.value, rawValues: row.rawValues } : row)); }} /></div><div><Label htmlFor={`bulk-values-${index}`}>{t('variants.bulkOptionValues')}</Label><Input id={`bulk-values-${index}`} value={option.rawValues} onChange={(event) => { setPresetAxesUsed(false); setOptions((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, rawValues: event.target.value } : row)); }} /><ul aria-label={t('variants.bulkPreview')} className="mt-2 flex flex-wrap gap-2">{splitValues(option.rawValues).map((value) => <li key={value}><span className="inline-flex rounded-badge border border-border bg-muted px-2 py-1 text-caption">{value}</span></li>)}</ul></div></fieldset>)}
    {options.length < 3 ? <Button type="button" variant="outline" className="min-h-11" onClick={() => { setPresetAxesUsed(false); setOptions((current) => [...current, { name: '', rawValues: '' }]); }}>{t('variants.bulkAddOption')}</Button> : null}
    <div><Label htmlFor="bulk-stock">{t('variants.stock')}</Label><Input id="bulk-stock" inputMode="numeric" dir="ltr" value={stock} onChange={(event) => setStock(event.target.value)} /></div>
    <div><Label htmlFor="bulk-price">{t('variants.price')}</Label><Input id="bulk-price" inputMode="decimal" dir="ltr" value={price} onChange={(event) => setPrice(event.target.value)} /></div>
    <section aria-live="polite" className="rounded-control border border-border bg-muted p-3"><h3 className="text-label text-foreground">{t('variants.bulkPreview')}</h3><p className="mt-1 text-caption text-foreground">{t('variants.bulkCount', { count: formatNumber(cardinality, lang, { useGrouping: false }) })}</p>{matrix.length > 0 ? <ol className="mt-2 list-inside list-decimal space-y-1 text-caption">{matrix.slice(0, MAX_VARIANTS).map((values) => <li key={values.join('|')}>{values.join(' / ')}</li>)}</ol> : null}</section>
    {exceedsLimit ? <p role="alert" className="text-caption text-destructive">{t('variants.bulkLimit')}</p> : null}{errorKey ? <p role="alert" className="text-caption text-destructive">{t(errorKey)}</p> : null}
    <Button type="button" className="min-h-11 w-full" disabled={mutation.isPending || matrix.length === 0 || exceedsLimit || !Number.isInteger(toNumber(normalizeNumber(stock), Number.NaN)) || toNumber(normalizeNumber(stock), -1) < 0 || (price.trim().length > 0 && (!Number.isFinite(toNumber(normalizeNumber(price), Number.NaN)) || toNumber(normalizeNumber(price), -1) < 0))} onClick={create}>{t('variants.bulkConfirm', { count: formatNumber(cardinality, lang, { useGrouping: false }) })}</Button>
  </div></BottomSheet>;
}
