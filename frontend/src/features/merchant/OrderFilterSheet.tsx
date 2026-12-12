import '@/shared/lib/i18n-v030c';
// v0.3.5-a copy (the four pickers) rides the lazy `i18n-v035a` bundle so the entry chunk
// keeps its budget (ADR-0015 §5). This sheet is already a `React.lazy` chunk.
import '@/shared/lib/i18n-v035a';
// v0.4.0 copy (multi-status/payment, tracking and carrier axes) rides `i18n-v040`.
import '@/shared/lib/i18n-v040';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { useIranLocations } from '@/shared/data/iran-locations';
import { categorySubtreeIds, flattenCategories } from '@/shared/lib/category-tree';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Calendar } from '@/shared/ui/icons';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { SearchableCombobox, type SearchableComboboxOption } from '@/shared/ui/searchable-combobox';
import { SegmentedControl } from '@/shared/ui/segmented-control';
import type { components } from '@/types/api';
import {
  MAX_CARRIER_LENGTH,
  MAX_PAYMENT_METHOD_FILTERS,
  MAX_STATUS_FILTERS,
} from './merchant-state';

type Category = components['schemas']['CategoryDto'];
type Product = components['schemas']['ProductDto'];
type FilterOptions = components['schemas']['OrderFilterOptionsDto'];

/** v0.4.0 §2.3 — the caps live in `merchant-state` so the page serializes by the same numbers. */
export { MAX_CARRIER_LENGTH, MAX_PAYMENT_METHOD_FILTERS, MAX_STATUS_FILTERS };

/**
 * v0.3.0-c §3.1 — the advanced axes. Ids drive the request; the display names are
 * kept next to them so the removable chip row can label a filter without holding
 * a second copy of server data in the page (and without re-querying a title the
 * user has already chosen).
 *
 * v0.4.0 §2.3 adds the four multi-value axes behind `orders.bulkAtomic`; when the
 * flag is off the sheet never writes them, so the request stays the pre-v0.4.0 one.
 */
export interface AdvancedFilters {
  province?: string;
  city?: string;
  categoryId?: string;
  categoryName?: string;
  productId?: string;
  productTitle?: string;
  fromDate?: string;
  toDate?: string;
  /** `orders.bulkAtomic` — mutually exclusive with `status` (the single axis). */
  statuses?: string[];
  paymentMethods?: string[];
  hasTracking?: 'with' | 'without';
  carrier?: string;
}

/** Adds `value` to `list` (cap `max`) or removes it; `undefined` when the list empties. */
function toggleLimited(
  list: readonly string[] | undefined,
  value: string,
  max: number,
): string[] | undefined {
  const current = list ?? [];
  if (current.includes(value)) {
    const next = current.filter((entry) => entry !== value);
    return next.length > 0 ? next : undefined;
  }
  if (current.length >= max) {
    return list ? [...list] : undefined;
  }
  return [...current, value];
}

export interface OrderFilterStatusOption {
  value: string;
  label: string;
  count?: number;
}

const SEARCH_DEBOUNCE_MS = 300;

/**
 * The repo's date-field contract (`CouponFormSheet`): a native date input with the
 * picker indicator stretched invisibly over the whole field, so there is exactly
 * one calendar affordance and no browser-default double arrow.
 */
const DATE_INPUT_CLASS =
  'appearance-none tabular-nums pe-9 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0';

function categoryLabel(category: Category, lang: string): string {
  return lang === 'en' && category.nameEn ? category.nameEn : category.name;
}

function productLabel(product: Product, lang: string): string {
  return lang === 'en' && product.nameEn ? product.nameEn : product.name;
}

/** `yyyy-mm-dd` sorts lexicographically, so no Date parsing is needed to compare. */
function isInvalidRange(fromDate?: string, toDate?: string): boolean {
  return Boolean(fromDate && toDate && fromDate > toDate);
}

export interface OrderFilterSheetProps {
  open: boolean;
  tenantKey: string;
  status: string | undefined;
  payment: string | undefined;
  advanced: AdvancedFilters;
  /** `orders.bulkAtomic` — renders the multi-value/tracking/carrier axes. */
  opsEnabled?: boolean;
  statusOptions: readonly OrderFilterStatusOption[];
  paymentOptions: readonly { value: string; label: string }[];
  onStatusChange: (next: string | undefined) => void;
  onPaymentChange: (next: string | undefined) => void;
  onAdvancedChange: (next: AdvancedFilters) => void;
  /** «پاک کردن فیلترها» — clears the draft only; «اعمال فیلتر» commits it. */
  onClear: () => void;
  onApply: () => void;
  onClose: () => void;
}

/**
 * The one filter drawer of the merchant orders list.
 *
 * Lazy-loaded by `MerchantOrdersPage` (`React.lazy`), so the three facet queries
 * below — and the option rendering they feed — never reach the entry chunk. It is
 * a controlled component: the page owns the uncommitted draft and decides when an
 * «اعمال فیلتر» becomes a committed filter.
 */
export function OrderFilterSheet({
  open,
  tenantKey,
  status,
  payment,
  advanced,
  opsEnabled = false,
  statusOptions,
  paymentOptions,
  onStatusChange,
  onPaymentChange,
  onAdvancedChange,
  onClear,
  onApply,
  onClose,
}: OrderFilterSheetProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);

  const [productSearch, setProductSearch] = useState('');
  const [productQueryText, setProductQueryText] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setProductQueryText(productSearch.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [productSearch]);

  // Reopening the sheet starts from a clean product search, never the last term.
  useEffect(() => {
    if (!open) {
      setProductSearch('');
      setProductQueryText('');
    }
  }, [open]);

  const facetsQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'order-filter-options'],
    queryFn: async (): Promise<FilterOptions> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/orders/filter-options');
      if (error || !data) {
        throw new Error('Failed to load order filter options');
      }
      return data;
    },
    enabled: open,
    staleTime: 5 * 60_000,
  });

  const categoriesQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'categories', 'filter-options'],
    queryFn: async (): Promise<Category[]> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/categories', {
        params: { query: { page: 1, pageSize: 100 } },
      });
      if (error || !data) {
        throw new Error('Failed to load categories');
      }
      return data.items;
    },
    enabled: open,
    staleTime: 5 * 60_000,
  });

  const productsQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'products', 'filter-options', productQueryText],
    queryFn: async (): Promise<Product[]> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products', {
        params: {
          query: { page: 1, pageSize: 20, q: productQueryText || undefined },
        },
      });
      if (error || !data) {
        throw new Error('Failed to load products');
      }
      return data.items;
    },
    enabled: open,
    staleTime: 60_000,
  });

  const provinces = facetsQuery.data?.provinces ?? [];
  const cities = facetsQuery.data?.cities ?? [];
  const hasFacets = provinces.length > 0 || cities.length > 0;

  // F1-5 — provinces/cities come from the shared Iranian location table (lazily imported
  // chunk) instead of the shop's order facets, so the merchant can filter by a province the
  // shop has never shipped to yet. The facets query stays for the hint below.
  const { status: locationsStatus, locations } = useIranLocations();

  const provinceOptions = useMemo<SearchableComboboxOption[]>(() => {
    if (!locations) {
      return [];
    }
    const rows = [...locations.provinces]
      .sort((a, b) => a.name.localeCompare(b.name, 'fa'))
      .map((province) => ({ value: province.name, label: province.name }));
    // A saved filter (URL/bookmark) may carry a province the table does not know; it stays
    // visible and selected until the merchant picks something else.
    if (advanced.province && !locations.findProvince(advanced.province)) {
      rows.unshift({ value: advanced.province, label: advanced.province });
    }
    return rows;
  }, [advanced.province, locations]);

  const cityOptions = useMemo<SearchableComboboxOption[]>(() => {
    if (!locations) {
      return [];
    }
    const province = advanced.province ? locations.findProvince(advanced.province) : undefined;
    // No province (or one outside the table) ⇒ every city is offered, which is the
    // behaviour the old facet select had; a known province narrows to its counties.
    const counties = province ? locations.countiesOf(province.id) : locations.counties;
    const rows = counties.map((county) => ({
      value: county.name,
      label: county.name,
      hint: province ? undefined : county.provinceName,
    }));
    if (advanced.city && !rows.some((row) => row.value === advanced.city)) {
      rows.unshift({ value: advanced.city, label: advanced.city, hint: undefined });
    }
    return rows;
  }, [advanced.city, advanced.province, locations]);

  const categoryRows = useMemo(
    () => flattenCategories(categoriesQuery.data ?? []),
    [categoriesQuery.data],
  );

  const categoryOptions = useMemo<SearchableComboboxOption[]>(
    () =>
      categoryRows.map(({ category, depth }) => ({
        value: category.id,
        label: `${'— '.repeat(depth)}${categoryLabel(category, lang)}`,
      })),
    [categoryRows, lang],
  );

  // Products of the selected category's whole subtree — the tree helper owns the walk so the
  // merchant panel and the storefront agree on what "inside this category" means.
  const productOptions = useMemo<SearchableComboboxOption[]>(() => {
    const page = productsQuery.data ?? [];
    const subtree = advanced.categoryId
      ? categorySubtreeIds(categoriesQuery.data ?? [], advanced.categoryId)
      : null;
    const rows = page
      .filter((product) => !subtree || subtree.has(product.categoryId ?? ''))
      .map((product) => ({ value: product.id, label: productLabel(product, lang) }));
    // Keep an already-chosen product visible even when it is not on the current page.
    if (advanced.productId && !rows.some((row) => row.value === advanced.productId)) {
      rows.unshift({
        value: advanced.productId,
        label: advanced.productTitle ?? advanced.productId,
      });
    }
    return rows;
  }, [
    advanced.categoryId,
    advanced.productId,
    advanced.productTitle,
    categoriesQuery.data,
    lang,
    productsQuery.data,
  ]);

  const invalidRange = isInvalidRange(advanced.fromDate, advanced.toDate);
  const statusesSelected = advanced.statuses ?? [];

  const patch = (next: Partial<AdvancedFilters>) => onAdvancedChange({ ...advanced, ...next });

  /** A province change keeps a still-valid city and drops one from another province. */
  const changeProvince = (next: string | null) => {
    const province = next ? locations?.findProvince(next) : undefined;
    const cityStillValid =
      Boolean(next) &&
      Boolean(advanced.city) &&
      (province ? Boolean(locations?.findCounty(advanced.city, province.id)) : true);
    patch({ province: next ?? undefined, city: cityStillValid ? advanced.city : undefined });
  };

  /** A category change drops a product that is no longer inside the new subtree. */
  const changeCategory = (nextId: string | null) => {
    const row = categoryRows.find((entry) => entry.category.id === nextId);
    const next: Partial<AdvancedFilters> = {
      categoryId: nextId ?? undefined,
      categoryName: row ? categoryLabel(row.category, lang) : undefined,
    };
    if (advanced.productId && nextId) {
      const subtree = categorySubtreeIds(categoriesQuery.data ?? [], nextId);
      const product = (productsQuery.data ?? []).find((entry) => entry.id === advanced.productId);
      if (!product || !subtree.has(product.categoryId ?? '')) {
        next.productId = undefined;
        next.productTitle = undefined;
      }
    }
    patch(next);
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      // «فیلترها» — same string the toolbar button carries, so the drawer and its
      // trigger never read as two different things (and the wave-9 suite's
      // `dialog` name stays stable).
      title={t('filters.button')}
      size="tall"
      footer={
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" className="min-h-11 flex-1 shrink-0" onClick={onClear}>
            {t('filters.clear')}
          </Button>
          <Button
            type="button"
            className="min-h-11 flex-1 shrink-0"
            disabled={invalidRange}
            onClick={onApply}
          >
            {t('orders.filters.apply')}
          </Button>
        </div>
      }
    >
      <div className="space-y-5 pb-2">
        <div className="space-y-2">
          <h3 className="text-label text-foreground">{t('filters.orderStatus')}</h3>
          <FilterChips<string>
            mode="single"
            ariaLabel={t('filters.orderStatus')}
            options={statusOptions}
            selected={status ? [status] : []}
            onClear={() => onStatusChange(undefined)}
            onToggle={(next) => onStatusChange(next === status ? undefined : next)}
          />
        </div>

        <div className="space-y-2">
          <h3 className="text-label text-foreground">{t('filters.receiptStatus')}</h3>
          <FilterChips<string>
            mode="single"
            ariaLabel={t('filters.receiptStatus')}
            options={paymentOptions}
            selected={payment ? [payment] : []}
            onClear={() => onPaymentChange(undefined)}
            onToggle={(next) => onPaymentChange(next === payment ? undefined : next)}
          />
        </div>

        {opsEnabled ? (
          <div className="space-y-4 rounded-control border border-border p-3">
            <div className="space-y-2">
              <h3 className="text-label text-foreground">{t('filters.statusesMulti.label')}</h3>
              <FilterChips<string>
                mode="multi"
                ariaLabel={t('filters.statusesMulti.label')}
                options={statusOptions.map((option) => ({
                  value: option.value,
                  label: option.label,
                  count: option.count,
                  disabled:
                    statusesSelected.length >= MAX_STATUS_FILTERS &&
                    !statusesSelected.includes(option.value),
                }))}
                selected={statusesSelected}
                onClear={() => patch({ statuses: undefined })}
                onToggle={(next) => {
                  // The single-status axis and this one are mutually exclusive: picking
                  // here drops the committed single status instead of intersecting with it
                  // server side, which would silently return an empty list.
                  if (status) {
                    onStatusChange(undefined);
                  }
                  patch({ statuses: toggleLimited(statusesSelected, next, MAX_STATUS_FILTERS) });
                }}
              />
              {status ? (
                <p className="text-caption text-muted-foreground">
                  {t('filters.statusesMulti.clearsSingle')}
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <h3 className="text-label text-foreground">{t('filters.paymentMethodsMulti.label')}</h3>
              <FilterChips<string>
                mode="multi"
                ariaLabel={t('filters.paymentMethodsMulti.label')}
                options={paymentOptions.map((option) => ({
                  value: option.value,
                  label: option.label,
                  disabled:
                    (advanced.paymentMethods?.length ?? 0) >= MAX_PAYMENT_METHOD_FILTERS &&
                    !(advanced.paymentMethods ?? []).includes(option.value),
                }))}
                selected={advanced.paymentMethods ?? []}
                onClear={() => patch({ paymentMethods: undefined })}
                onToggle={(next) =>
                  patch({
                    paymentMethods: toggleLimited(
                      advanced.paymentMethods,
                      next,
                      MAX_PAYMENT_METHOD_FILTERS,
                    ),
                  })
                }
              />
            </div>

            <div className="space-y-2">
              <h3 className="text-label text-foreground">{t('filters.hasTracking.label')}</h3>
              <SegmentedControl<'any' | 'with' | 'without'>
                ariaLabel={t('filters.hasTracking.label')}
                size="sm"
                value={advanced.hasTracking ?? 'any'}
                onChange={(next) => patch({ hasTracking: next === 'any' ? undefined : next })}
                options={[
                  { value: 'any', label: t('filters.hasTracking.any') },
                  { value: 'with', label: t('filters.hasTracking.with') },
                  { value: 'without', label: t('filters.hasTracking.without') },
                ]}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="orders-filter-carrier">{t('filters.carrier.label')}</Label>
              <Input
                id="orders-filter-carrier"
                type="text"
                maxLength={MAX_CARRIER_LENGTH}
                placeholder={t('filters.carrier.placeholder')}
                value={advanced.carrier ?? ''}
                onChange={(event) => patch({ carrier: event.target.value || undefined })}
              />
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <SearchableCombobox
            id="orders-filter-province"
            label={t('filters.provincePicker.label')}
            placeholder={t('filters.provincePicker.placeholder')}
            searchPlaceholder={t('filters.provincePicker.searchPlaceholder')}
            showAllLabel={t('filters.provincePicker.showAll')}
            clearLabel={t('filters.provincePicker.clear')}
            noResultsLabel={t('filters.provincePicker.noResults')}
            options={provinceOptions}
            value={advanced.province ?? null}
            loading={locationsStatus === 'loading'}
            onChange={changeProvince}
          />

          <SearchableCombobox
            id="orders-filter-city"
            label={t('filters.cityPicker.label')}
            placeholder={t('filters.cityPicker.placeholder')}
            searchPlaceholder={t('filters.cityPicker.searchPlaceholder')}
            showAllLabel={t('filters.cityPicker.showAll')}
            clearLabel={t('filters.cityPicker.clear')}
            noResultsLabel={t('filters.cityPicker.noResults')}
            options={cityOptions}
            value={advanced.city ?? null}
            loading={locationsStatus === 'loading'}
            onChange={(next) => patch({ city: next ?? undefined })}
          />
        </div>

        {!facetsQuery.isLoading && !hasFacets ? (
          <p className="text-caption text-muted-foreground">{t('orders.filters.noFacets')}</p>
        ) : null}

        <SearchableCombobox
          id="orders-filter-category"
          label={t('filters.categoryPicker.label')}
          placeholder={t('filters.categoryPicker.placeholder')}
          searchPlaceholder={t('filters.categoryPicker.searchPlaceholder')}
          showAllLabel={t('filters.categoryPicker.showAll')}
          clearLabel={t('filters.categoryPicker.clear')}
          noResultsLabel={t('filters.categoryPicker.noResults')}
          options={categoryOptions}
          value={advanced.categoryId ?? null}
          loading={categoriesQuery.isLoading}
          error={categoriesQuery.isError ? t('app.errorTitle') : undefined}
          onChange={changeCategory}
        />

        <SearchableCombobox
          id="orders-filter-product"
          label={t('filters.productPicker.label')}
          placeholder={t('filters.productPicker.placeholder')}
          searchPlaceholder={t('filters.productPicker.searchPlaceholder')}
          showAllLabel={t('filters.productPicker.showAll')}
          clearLabel={t('filters.productPicker.clear')}
          noResultsLabel={t('filters.productPicker.noResults')}
          options={productOptions}
          value={advanced.productId ?? null}
          loading={productsQuery.isLoading}
          error={productsQuery.isError ? t('app.errorTitle') : undefined}
          onSearchChange={setProductSearch}
          onChange={(next) => {
            const option = productOptions.find((row) => row.value === next);
            patch({
              productId: next ?? undefined,
              // The chosen row already carries the localized title, so the chip never
              // depends on a second lookup of a product that scrolled out of the page.
              productTitle: option ? option.label : undefined,
            });
          }}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="orders-filter-from">{t('orders.filters.fromDate')}</Label>
            <div className="relative">
              <Input
                id="orders-filter-from"
                type="date"
                className={DATE_INPUT_CLASS}
                value={advanced.fromDate ?? ''}
                aria-invalid={invalidRange || undefined}
                onChange={(event) => patch({ fromDate: event.target.value || undefined })}
              />
              <Calendar
                className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="orders-filter-to">{t('orders.filters.toDate')}</Label>
            <div className="relative">
              <Input
                id="orders-filter-to"
                type="date"
                className={DATE_INPUT_CLASS}
                value={advanced.toDate ?? ''}
                aria-invalid={invalidRange || undefined}
                onChange={(event) => patch({ toDate: event.target.value || undefined })}
              />
              <Calendar
                className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
            </div>
          </div>
        </div>

        {/* The server answers 400 `invalid_date_range`; we never send that request. */}
        {invalidRange ? (
          <p role="status" className="text-caption text-destructive">
            {t('orders.filters.invalidRange')}
          </p>
        ) : null}
      </div>
    </BottomSheet>
  );
}
