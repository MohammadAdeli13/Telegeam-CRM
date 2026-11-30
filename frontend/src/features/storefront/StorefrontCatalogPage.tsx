import { useQuery } from '@tanstack/react-query';
import { Package, Search } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOutletContext, useParams } from 'react-router';
import { ProductCardV2 } from '@/features/storefront/ProductCardV2';
import { apiClient } from '@/shared/api/client';
import { toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Pagination } from '@/shared/ui/pagination';
import {
  SegmentedControl,
  type SegmentedControlOption,
} from '@/shared/ui/segmented-control';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { EmptyState, ErrorState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';
import { useStorefrontCart } from './cart-context';

type StorefrontShop = components['schemas']['StorefrontShopDto'];

type SortBy = 'newest' | 'price_asc' | 'price_desc';

const STOCK_FILTER = 'in-stock';

/**
 * Storefront catalogue (ADR-0004 §3.3 area; TASKS v0.2.5 row 2.2).
 *
 * Filter semantics are unchanged from v0.2.1: one category at a time (`categoryId`),
 * `sortBy` in `newest | price_asc | price_desc`, `inStockOnly` as an optional boolean,
 * and every filter change resets the page to 1. The chrome is rebuilt on the W1
 * primitives — `FilterChips` for categories, `SegmentedControl` for the sort order,
 * `ProductCardV2` for the grid, `SkeletonGroup` for loading.
 */
export function StorefrontCatalogPage() {
  const { t, i18n } = useTranslation();
  const { shopSlug = '' } = useParams();
  const shop = useOutletContext<StorefrontShop>();
  const { addItem, setQuantity, getQuantity } = useStorefrontCart();

  const [selectedCategoryId, setSelectedCategoryId] = useState<string | undefined>(undefined);
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<SortBy>('newest');
  const [inStockOnly, setInStockOnly] = useState(false);

  const lang = normalizeLanguage(i18n.language);

  const categoriesQuery = useQuery({
    queryKey: ['storefront-categories', shopSlug],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/storefront/{shopSlug}/categories', {
        params: { path: { shopSlug } },
      });
      if (error || !data) {
        throw new Error('Failed to load categories');
      }
      return data;
    },
  });

  const productsQuery = useQuery({
    queryKey: [
      'storefront-products',
      shopSlug,
      page,
      selectedCategoryId ?? 'all',
      searchTerm.trim(),
      sortBy,
      inStockOnly,
    ],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/storefront/{shopSlug}/products', {
        params: {
          path: { shopSlug },
          query: {
            categoryId: selectedCategoryId,
            q: searchTerm.trim() || undefined,
            page,
            pageSize: 20,
            sortBy,
            inStockOnly: inStockOnly || undefined,
          },
        },
      });
      if (error || !data) {
        throw new Error('Failed to load products');
      }
      return data;
    },
  });

  const sortOptions: ReadonlyArray<SegmentedControlOption<SortBy>> = [
    { value: 'newest', label: t('storefront.sortNewest') },
    { value: 'price_asc', label: t('storefront.sortPriceAsc') },
    { value: 'price_desc', label: t('storefront.sortPriceDesc') },
  ];

  const categoryOptions = (categoriesQuery.data ?? []).map((category) => ({
    value: category.id,
    label: lang === 'en' && category.nameEn ? category.nameEn : category.name,
  }));

  const items = productsQuery.data?.items ?? [];
  // The API already applies `inStockOnly`; the grid repeats the filter so a stale
  // page that was fetched before the toggle can never render a sold-out card.
  const visibleItems = inStockOnly ? items.filter((item) => toNumber(item.stock) > 0) : items;

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="storefront-search" className="sr-only">
          {t('storefront.searchLabel')}
        </Label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id="storefront-search"
            type="search"
            inputMode="search"
            value={searchTerm}
            onChange={(event) => {
              setSearchTerm(event.target.value);
              setPage(1);
            }}
            placeholder={t('storefront.searchPlaceholder')}
            className="ps-9"
          />
        </div>
      </div>

      {categoryOptions.length > 0 ? (
        <FilterChips
          mode="single"
          ariaLabel={t('storefront.categoriesLabel')}
          options={categoryOptions}
          selected={selectedCategoryId ? [selectedCategoryId] : []}
          onToggle={(categoryId) => {
            setSelectedCategoryId(categoryId);
            setPage(1);
          }}
          onClear={() => {
            setSelectedCategoryId(undefined);
            setPage(1);
          }}
        />
      ) : null}

      <SegmentedControl
        ariaLabel={t('storefront.sortLabel')}
        value={sortBy}
        options={sortOptions}
        onChange={(next) => {
          setSortBy(next);
          setPage(1);
        }}
      />

      <FilterChips
        ariaLabel={t('storefront.stockFilterLabel')}
        options={[{ value: STOCK_FILTER, label: t('storefront.inStockOnlyLabel') }]}
        selected={inStockOnly ? [STOCK_FILTER] : []}
        onToggle={() => {
          setInStockOnly((current) => !current);
          setPage(1);
        }}
      />

      {productsQuery.isLoading ? (
        <SkeletonGroup variant="card" count={6} />
      ) : productsQuery.isError ? (
        <ErrorState onRetry={() => void productsQuery.refetch()} />
      ) : visibleItems.length === 0 ? (
        <EmptyState
          icon={<Package className="size-6" aria-hidden="true" />}
          description={t('storefront.emptyProducts')}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {visibleItems.map((product) => {
              const title = lang === 'en' && product.nameEn ? product.nameEn : product.name;
              const stock = toNumber(product.stock);
              const price = toNumber(product.price);
              const quantity = getQuantity(product.id);
              const imageUrl = product.primaryImageUrl ?? shop.defaultProductImageUrl ?? null;

              return (
                <ProductCardV2
                  key={product.id}
                  product={{
                    id: product.id,
                    name: title,
                    price,
                    currency: shop.currency,
                    imageUrl,
                    stock,
                  }}
                  productHref={`/s/${shopSlug}/products/${product.id}`}
                  language={lang}
                  quantityInCart={quantity}
                  onAdd={() => {
                    addItem({
                      productId: product.id,
                      name: product.name,
                      nameEn: product.nameEn,
                      unitPrice: price,
                      stock,
                      imageUrl,
                    });
                  }}
                  onIncrement={() => setQuantity(product.id, quantity + 1)}
                  onDecrement={() => setQuantity(product.id, quantity - 1)}
                />
              );
            })}
          </div>

          <Pagination
            page={toNumber(productsQuery.data?.page, 1)}
            pageSize={toNumber(productsQuery.data?.pageSize, 20)}
            total={toNumber(productsQuery.data?.total, 0)}
            onPageChange={setPage}
          />
        </>
      )}
    </div>
  );
}
