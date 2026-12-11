import '@/shared/lib/i18n-v030c';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { flattenCategories } from '@/shared/lib/category-tree';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Calendar } from '@/shared/ui/icons';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Select } from '@/shared/ui/select';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import type { components } from '@/types/api';

type Category = components['schemas']['CategoryDto'];
type Product = components['schemas']['ProductDto'];
type FilterOptions = components['schemas']['OrderFilterOptionsDto'];

/**
 * v0.3.0-c §3.1 — the advanced axes. Ids drive the request; the display names are
 * kept next to them so the removable chip row can label a filter without holding
 * a second copy of server data in the page (and without re-querying a title the
 * user has already chosen).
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

  // City choices follow the chosen province; with no province every city is offered.
  // The memo reads the query's own array (not the `?? []` local) so its dependency
  // is stable — a fresh empty array every render would re-run it forever.
  const cityOptions = useMemo(() => {
    const rows = facetsQuery.data?.cities ?? [];
    return advanced.province ? rows.filter((row) => row.province === advanced.province) : rows;
  }, [facetsQuery.data?.cities, advanced.province]);

  const categoryRows = useMemo(
    () => flattenCategories(categoriesQuery.data ?? []),
    [categoriesQuery.data],
  );

  const invalidRange = isInvalidRange(advanced.fromDate, advanced.toDate);

  const patch = (next: Partial<AdvancedFilters>) => onAdvancedChange({ ...advanced, ...next });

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

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="orders-filter-province">{t('orders.filters.province')}</Label>
            <Select
              id="orders-filter-province"
              value={advanced.province ?? ''}
              disabled={facetsQuery.isLoading}
              onChange={(event) =>
                // A province change drops the city it no longer belongs to.
                patch({ province: event.target.value || undefined, city: undefined })
              }
            >
              <option value="">{t('orders.filters.allProvinces')}</option>
              {provinces.map((province) => (
                <option key={province} value={province}>
                  {province}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="orders-filter-city">{t('orders.filters.city')}</Label>
            <Select
              id="orders-filter-city"
              value={advanced.city ?? ''}
              disabled={facetsQuery.isLoading || cityOptions.length === 0}
              onChange={(event) => patch({ city: event.target.value || undefined })}
            >
              <option value="">{t('orders.filters.allCities')}</option>
              {cityOptions.map((row) => (
                <option key={`${row.province}·${row.city}`} value={row.city}>
                  {row.city}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {!facetsQuery.isLoading && !hasFacets ? (
          <p className="text-caption text-muted-foreground">{t('orders.filters.noFacets')}</p>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="orders-filter-category">{t('orders.filters.category')}</Label>
          <Select
            id="orders-filter-category"
            value={advanced.categoryId ?? ''}
            onChange={(event) => {
              const nextId = event.target.value || undefined;
              const row = categoryRows.find((entry) => entry.category.id === nextId);
              patch({
                categoryId: nextId,
                categoryName: row ? categoryLabel(row.category, lang) : undefined,
              });
            }}
          >
            <option value="">{t('orders.filters.allCategories')}</option>
            {categoryRows.map(({ category, depth }) => (
              <option key={category.id} value={category.id}>
                {`${'— '.repeat(depth)}${categoryLabel(category, lang)}`}
              </option>
            ))}
          </Select>
          {categoriesQuery.isError ? (
            <p role="status" className="text-caption text-destructive">
              {t('app.errorTitle')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="orders-filter-product-search">{t('orders.filters.product')}</Label>
          <Input
            id="orders-filter-product-search"
            type="search"
            value={productSearch}
            onChange={(event) => setProductSearch(event.target.value)}
            placeholder={t('orders.filters.product')}
            autoComplete="off"
          />
          <Select
            id="orders-filter-product"
            aria-label={t('orders.filters.product')}
            value={advanced.productId ?? ''}
            onChange={(event) => {
              const nextId = event.target.value || undefined;
              const product = (productsQuery.data ?? []).find((entry) => entry.id === nextId);
              patch({
                productId: nextId,
                productTitle: product ? productLabel(product, lang) : undefined,
              });
            }}
          >
            <option value="">{t('orders.filters.allProducts')}</option>
            {(productsQuery.data ?? []).map((product) => (
              <option key={product.id} value={product.id}>
                {productLabel(product, lang)}
              </option>
            ))}
          </Select>
          {productsQuery.isLoading ? <SkeletonGroup variant="row" count={1} /> : null}
          {productsQuery.isError ? (
            <p role="status" className="text-caption text-destructive">
              {t('app.errorTitle')}
            </p>
          ) : null}
        </div>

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
