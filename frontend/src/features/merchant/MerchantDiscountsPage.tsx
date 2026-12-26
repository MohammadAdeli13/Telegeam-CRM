import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Tag } from '@/shared/ui/icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, problemMessage } from '@/shared/api/client';
import { formatMoney, formatNumber, toLatinDigits, toNumber } from '@/shared/lib/format';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import { pushTelegramBackButton, triggerHaptic } from '@/shared/lib/telegram';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { MoneyInput } from '@/shared/ui/money-input';
import { Pagination } from '@/shared/ui/pagination';
import { Select } from '@/shared/ui/select';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';
import { discountGuardError } from './discount-rules';
import { MerchantCouponsTab } from './MerchantCouponsTab';
import { useUsedCategories } from './taxonomy-api';

type BulkDiscountRequest = components['schemas']['BulkDiscountRequest'];
type BulkDiscountResult = components['schemas']['BulkDiscountResultDto'];
type ProductDto = components['schemas']['ProductDto'];

type DiscountTarget = 'category' | 'products';
type DiscountMode = 'percent' | 'fixed' | 'clear';
/** §2.1 — the page hosts two tabs and the subtitle follows the active one. */
type DiscountTab = 'products' | 'coupons';

/** Rows per picker page — the same contract `GET /merchant/products` already serves. */
const PICKER_PAGE_SIZE = 50;

/**
 * W4 — the five per-row skip outcomes the API can return. The wire codes never
 * reach visible text; an unknown code falls back to the generic copy.
 */
const SKIP_REASON_KEYS: Record<string, string> = {
  not_found: 'merchant.discounts.reasonNotFound',
  price_not_below_base: 'merchant.discounts.reasonPriceNotBelowBase',
  no_discount: 'merchant.discounts.reasonNoDiscount',
  unchanged: 'merchant.discounts.reasonUnchanged',
  compare_at_conflict: 'merchant.discounts.reasonCompareAtConflict',
  fixed_discount_exceeds_price: 'merchant.discounts.reasonFixedDiscountExceedsPrice',
};

function productLabel(product: ProductDto, lang: string): string {
  return lang === 'en' ? product.nameEn || product.name : product.name;
}

/**
 * v0.3.0-b4 W3 — the discounts page hosts two tabs: the bulk product-discount
 * surface (unchanged, `forceMount` keeps its in-progress form state alive when
 * the merchant peeks at coupon codes) and the new «کدهای تخفیف» tab.
 */
export function MerchantDiscountsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);
  const isRtl = getDirection(lang) === 'rtl';
  /** Same convention as the storefront product page: the arrow points «back». */
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const shop = session?.activeTenant;
  const tenantKey = shop?.id ?? 'none';
  const currency = shop?.currency ?? 'IRT';

  /**
   * §2.1 — the route owns the native Telegram BackButton for its lifetime; the
   * ref-counted bridge restores the previous handler on unmount automatically.
   */
  useEffect(() => pushTelegramBackButton(() => navigate(-1)), [navigate]);

  const [activeTab, setActiveTab] = useState<DiscountTab>('products');
  const [target, setTarget] = useState<DiscountTarget>('category');
  const [categoryId, setCategoryId] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mode, setMode] = useState<DiscountMode>('percent');
  const [value, setValue] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);
  const [guardError, setGuardError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkDiscountResult | null>(null);

  const productsQuery = useQuery({
    queryKey: [
      'merchant',
      tenantKey,
      'products',
      'discount-picker',
      page,
      searchTerm.trim(),
    ],
    enabled: Boolean(shop) && target === 'products',
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products', {
        params: {
          query: {
            page,
            pageSize: PICKER_PAGE_SIZE,
            q: searchTerm.trim() || undefined,
          },
        },
      });
      if (error || !data) {
        throw new Error('Failed to load products');
      }
      return data;
    },
  });

  /** A4 — only the shop's populated categories are selectable, so an empty
   *  category can never be submitted and trigger `discount_category_empty`. */
  const usedCategoriesQuery = useUsedCategories(
    tenantKey,
    Boolean(shop) && activeTab === 'products' && target === 'category',
  );
  const usedCategories = usedCategoriesQuery.data ?? [];

  const discountMutation = useMutation({
    mutationFn: async (body: BulkDiscountRequest) => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/products/discount', {
        body,
      });
      if (error || !data) {
        throw error ?? new Error('Discount request failed');
      }
      return data;
    },
    onSuccess: (data) => {
      triggerHaptic('success');
      setServerError(null);
      setResult(data);
      // Every product-priced slice the panel reads follows the same family key.
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'kpi-products'] });
    },
    onError: (error) => {
      triggerHaptic('error');
      setResult(null);
      setServerError(problemMessage(error, t));
    },
  });

  const toggleProduct = (id: string) => {
    triggerHaptic('selection');
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const submit = () => {
    const nextError = discountGuardError({ target, globalCategoryId: categoryId, productIds: selectedIds, mode, value });
    setGuardError(nextError);
    if (nextError) {
      triggerHaptic('error');
      return;
    }
    const numeric = mode === 'clear' ? null : Number(toLatinDigits(value.trim()));
    setResult(null);
    setServerError(null);
    discountMutation.mutate({
      globalCategoryId: target === 'category' ? categoryId : null,
      productIds: target === 'products' ? selectedIds : null,
      mode,
      value: numeric,
    });
  };

  const valueHint =
    mode === 'percent'
      ? t('merchant.discounts.valueHintPercent')
      : t('merchant.discounts.valueHintFixed');

  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-page-title text-foreground">{t('merchant.discounts.title')}</h1>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 shrink-0 px-2"
            aria-label={t('common.back')}
            onClick={() => navigate(-1)}
          >
            <BackIcon className="size-4 shrink-0" aria-hidden="true" />
            <span>{t('common.back')}</span>
          </Button>
        </div>
        {/* §2.1 — the subtitle describes the ACTIVE tab, never a merged claim. */}
        <p data-testid="discounts-subtitle" className="text-caption text-muted-foreground">
          {activeTab === 'coupons'
            ? t('merchant.discounts.subtitleCoupons')
            : t('merchant.discounts.subtitleProducts')}
        </p>
      </header>

      <Tabs value={activeTab} onValueChange={(next) => setActiveTab(next as DiscountTab)}>
        <TabsList aria-label={t('merchant.discounts.title')}>
          <TabsTrigger value="products">{t('merchant.discounts.tabProducts')}</TabsTrigger>
          <TabsTrigger value="coupons">{t('merchant.discounts.tabCoupons')}</TabsTrigger>
        </TabsList>

        <TabsContent value="products" forceMount className="mt-4 space-y-4 data-[state=inactive]:hidden">
          <Card className="space-y-4">
            <FilterChips
              ariaLabel={t('merchant.discounts.targetLabel')}
              mode="single"
              selected={[target]}
              onToggle={(next) => {
                setTarget(next);
                setGuardError(null);
                setPage(1);
              }}
              options={[
                { value: 'category', label: t('merchant.discounts.targetCategory') },
                { value: 'products', label: t('merchant.discounts.targetProducts') },
              ]}
            />

            {target === 'category' ? (
              <div className="space-y-2">
                {usedCategoriesQuery.isLoading ? (
                  <LoadingState rows={2} />
                ) : usedCategoriesQuery.isError ? (
                  <ErrorState
                    message={t('taxonomy.usedCategories.error')}
                    onRetry={() => void usedCategoriesQuery.refetch()}
                  />
                ) : usedCategories.length === 0 ? (
                  <EmptyState
                    embedded
                    description={t('taxonomy.usedCategories.emptyDiscount')}
                    icon={<Tag className="size-6" strokeWidth={1.75} aria-hidden="true" />}
                  />
                ) : (
                  <>
                    <Label htmlFor="discount-category">{t('taxonomy.category')}</Label>
                    <Select
                      id="discount-category"
                      dir="auto"
                      value={categoryId}
                      aria-invalid={guardError === 'discount_target_required'}
                      onChange={(event) => {
                        setCategoryId(event.target.value);
                        setGuardError(null);
                      }}
                    >
                      <option value="">{t('merchant.discounts.chooseCategory')}</option>
                      {usedCategories.map((category) => (
                        <option key={category.globalCategoryId} value={category.globalCategoryId}>
                          {category.pathFa || category.titleFa}
                        </option>
                      ))}
                    </Select>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <Input
                  type="search"
                  aria-label={t('common.search')}
                  value={searchTerm}
                  onChange={(event) => {
                    setSearchTerm(event.target.value);
                    setPage(1);
                    setGuardError(null);
                  }}
                  placeholder={t('merchant.catalog.searchProducts')}
                />
                {productsQuery.isLoading ? (
                  <LoadingState rows={3} />
                ) : productsQuery.isError ? (
                  <ErrorState onRetry={() => void productsQuery.refetch()} />
                ) : !productsQuery.data || productsQuery.data.items.length === 0 ? (
                  <EmptyState
                    embedded
                    icon={<Tag className="size-6" aria-hidden="true" />}
                    description={t('merchant.catalog.emptyProducts')}
                  />
                ) : (
                  <>
                    <ul className="space-y-1">
                      {productsQuery.data.items.map((product) => (
                        <li key={product.id}>
                          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control border border-border bg-background px-3 py-1.5">
                            <input
                              type="checkbox"
                              className="size-4 shrink-0 accent-primary"
                              checked={selectedIds.includes(product.id)}
                              onChange={() => toggleProduct(product.id)}
                            />
                            <span className="min-w-0 flex-1 truncate text-body text-foreground">
                              {productLabel(product, lang)}
                            </span>
                            <bdi className="shrink-0 tabular-nums whitespace-nowrap text-caption font-medium text-muted-foreground">
                              {formatMoney(product.price, currency, lang)}
                            </bdi>
                          </label>
                        </li>
                      ))}
                    </ul>
                    <Pagination
                      page={page}
                      pageSize={PICKER_PAGE_SIZE}
                      total={toNumber(productsQuery.data.total)}
                      onPageChange={setPage}
                    />
                  </>
                )}
                <p aria-live="polite" className="tabular-nums text-caption text-muted-foreground">
                  {t('merchant.discounts.selectedCount', {
                    count: formatNumber(selectedIds.length, lang),
                  })}
                </p>
              </div>
            )}
          </Card>

          <Card className="space-y-4">
            <FilterChips
              ariaLabel={t('merchant.discounts.modeLabel')}
              mode="single"
              selected={[mode]}
              onToggle={(next) => {
                setMode(next);
                setGuardError(null);
              }}
              options={[
                { value: 'percent', label: t('merchant.discounts.modePercent') },
                { value: 'fixed', label: t('merchant.discounts.modeFixed') },
                { value: 'clear', label: t('merchant.discounts.modeClear') },
              ]}
            />

            {mode === 'clear' ? null : (
              <div>
                <Label htmlFor="discount-value">{t('merchant.discounts.valueLabel')}</Label>
                {mode === 'fixed' ? (
                  // F8 — a fixed discount is money: grouped while typing, raw on the wire.
                  // §2.1 — an amount field is LTR and start-aligned under `dir="ltr"`.
                  <MoneyInput
                    id="discount-value"
                    currency={currency}
                    value={value}
                    onChange={(raw) => {
                      setValue(raw);
                      setGuardError(null);
                    }}
                    aria-invalid={guardError === 'discount_value_invalid' || undefined}
                    aria-describedby="discount-value-hint"
                    className="text-start"
                  />
                ) : (
                  <Input
                    id="discount-value"
                    type="text"
                    inputMode="numeric"
                    dir="ltr"
                    value={value}
                    aria-invalid={guardError === 'discount_value_invalid' || undefined}
                    aria-describedby="discount-value-hint"
                    onChange={(event) => {
                      setValue(event.target.value);
                      setGuardError(null);
                    }}
                    className="tabular-nums"
                  />
                )}
                <p id="discount-value-hint" className="mt-1.5 text-caption text-muted-foreground">
                  {valueHint}
                </p>
              </div>
            )}

            {guardError || serverError ? (
              <p
                role="alert"
                className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-caption text-destructive-soft-foreground"
              >
                {guardError ? t(`errors.${guardError}`) : serverError}
              </p>
            ) : null}

            <Button
              type="button"
              className="w-full"
              onClick={submit}
              disabled={discountMutation.isPending}
              aria-busy={discountMutation.isPending || undefined}
            >
              {mode === 'clear' ? t('merchant.discounts.clear') : t('merchant.discounts.apply')}
            </Button>
          </Card>

          {result ? (
            <Card className="space-y-3">
              <h2 className="text-section-title text-foreground">
                {t('merchant.discounts.resultTitle')}
              </h2>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption">
                <span className="tabular-nums font-medium text-success-foreground">
                  {t('merchant.discounts.resultUpdated', {
                    count: formatNumber(result.updatedCount, lang),
                  })}
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {t('merchant.discounts.resultSkipped', {
                    count: formatNumber(result.skippedCount, lang),
                  })}
                </span>
              </div>
              <ul className="divide-y divide-border">
                {result.items.map((item) => {
                  const reasonKey = item.reason ? SKIP_REASON_KEYS[item.reason] : undefined;
                  return (
                    <li
                      key={item.productId}
                      className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2"
                    >
                      <span className="min-w-0 flex-1 truncate text-body text-foreground">
                        {item.name || item.productId.slice(0, 8)}
                      </span>
                      {item.status === 'updated' && item.newPrice !== null ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-caption font-medium text-foreground">
                          <bdi className="tabular-nums whitespace-nowrap">
                            {formatMoney(item.oldPrice, result.currency, lang)}
                          </bdi>
                          <ArrowRight
                            className="size-4 shrink-0 rtl:rotate-180"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <bdi className="tabular-nums whitespace-nowrap">
                            {formatMoney(item.newPrice, result.currency, lang)}
                          </bdi>
                        </span>
                      ) : (
                        <span
                          data-reason={item.reason ?? ''}
                          className={`shrink-0 text-caption ${item.reason === 'fixed_discount_exceeds_price' ? 'text-destructive-soft-foreground' : 'text-muted-foreground'}`}
                        >
                          {reasonKey ? t(reasonKey) : t('app.errorGeneric')}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          ) : null}
        </TabsContent>

        <TabsContent value="coupons" className="mt-4">
          <MerchantCouponsTab tenantKey={tenantKey} currency={currency} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
