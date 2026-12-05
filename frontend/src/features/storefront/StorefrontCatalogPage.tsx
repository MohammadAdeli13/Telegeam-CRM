import { useQuery } from '@tanstack/react-query';
import { Info, Search, SearchX, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router';
import { ProductCardV2 } from '@/features/storefront/ProductCardV2';
import { apiClient } from '@/shared/api/client';
import { formatNumber, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Pagination } from '@/shared/ui/pagination';
import {
  SegmentedControl,
  type SegmentedControlOption,
} from '@/shared/ui/segmented-control';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { ErrorState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';
import { useStorefrontCart } from './cart-context';

type StorefrontShop = components['schemas']['StorefrontShopDto'];

type SortBy = 'newest' | 'price_asc' | 'price_desc';

const STOCK_FILTER = 'in-stock';

/** Page size requested from the API; the footer renders the response's own range. */
const PAGE_SIZE = 20;

/**
 * Storefront shop window (PLP) — DESIGN_SPEC §4 (mobile-first, 360–375 px),
 * §6.3 (filter chips + segmented sort) and §6.8 (product card grid).
 *
 * State ownership:
 *  - server data  → TanStack Query (`categories`, `products`), never copied into
 *    component state;
 *  - URL state    → `?q=` is owned by this page's own search field (Wave 8: the
 *    chrome carries no search any more) and read by the products query;
 *  - local UI     → category, page, sort order and the in-stock toggle.
 *
 * Filter semantics are unchanged from v0.2.1: one category at a time
 * (`categoryId`), `sortBy` in `newest | price_asc | price_desc`, `inStockOnly`
 * as an optional boolean, and every filter change resets the page to 1.
 *
 * The empty branch is a designed card with `data-testid="catalog-empty"` — a
 * state a shopper can reason about and recover from, not an `ErrorState`
 * (`role="alert"` is reserved for real failures, acceptance C2-A7).
 */
export function StorefrontCatalogPage() {
  const { t, i18n } = useTranslation();
  const { shopSlug = '' } = useParams();
  const shop = useOutletContext<StorefrontShop>();
  const { addItem, setQuantity, getQuantity } = useStorefrontCart();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const searchTerm = (searchParams.get('q') ?? '').trim();

  const [selectedCategoryId, setSelectedCategoryId] = useState<string | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<SortBy>('newest');
  const [inStockOnly, setInStockOnly] = useState(false);
  // The field mirrors `?q=`: the URL stays the source of truth, the input only
  // holds what the shopper is typing until the form is submitted.
  const [searchInput, setSearchInput] = useState(searchTerm);

  useEffect(() => {
    setSearchInput(searchTerm);
  }, [searchTerm]);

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
      searchTerm,
      sortBy,
      inStockOnly,
    ],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/storefront/{shopSlug}/products', {
        params: {
          path: { shopSlug },
          query: {
            categoryId: selectedCategoryId,
            q: searchTerm || undefined,
            page,
            pageSize: PAGE_SIZE,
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

  const total = toNumber(productsQuery.data?.total, 0);
  const pageNumber = toNumber(productsQuery.data?.page, 1);
  const pageSize = toNumber(productsQuery.data?.pageSize, PAGE_SIZE);
  const rangeFrom = total === 0 ? 0 : (pageNumber - 1) * pageSize + 1;
  const rangeTo = Math.min(pageNumber * pageSize, total);
  const hasFilters = Boolean(searchTerm || selectedCategoryId || inStockOnly);

  const clearFilters = () => {
    setSelectedCategoryId(undefined);
    setInStockOnly(false);
    setPage(1);
    if (searchTerm) {
      void navigate({ pathname: `/s/${shopSlug}`, search: '' }, { replace: true });
    } else {
      // Nothing was filtered (an empty shop, not an over-filtered one): keep the
      // control meaningful by re-reading the catalogue instead of doing nothing.
      void productsQuery.refetch();
    }
  };

  /** `?q=` is the only owner of the term; the form writes it and the query reads it. */
  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const term = searchInput.trim();
    void navigate(
      { pathname: `/s/${shopSlug}`, search: term ? `?q=${encodeURIComponent(term)}` : '' },
      { replace: true },
    );
    setPage(1);
  };

  const clearSearch = () => {
    setSearchInput('');
    setPage(1);
    if (searchTerm) {
      void navigate({ pathname: `/s/${shopSlug}`, search: '' }, { replace: true });
    }
  };

  return (
    <div className="space-y-3 pb-2">
      <header className="space-y-2">
        {/* Shop name and the compact about/support CTA share the top row; the CTA
            keeps a 44 px target and never wraps, so the two cannot collide at 375 px. */}
        <div className="flex items-center justify-between gap-2">
          <h1 className="min-w-0 text-page-title text-foreground">{shop.name}</h1>
          <Link
            to={`/s/${shopSlug}/about`}
            aria-label={t('storefront.aboutCompactAria')}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-control border border-border bg-muted px-2 text-caption text-foreground"
          >
            <Info className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span>{t('storefront.aboutCompact')}</span>
          </Link>
        </div>

        <p className="text-body text-muted-foreground">{t('storefront.catalogLede')}</p>

        {/* The full search field lives here now (the chrome keeps none): the field
            inherits the page direction so the Persian placeholder and text start at
            the right, next to the magnifier, and English starts at the left. No
            `dir="auto"`: an empty auto-direction field resolves to LTR and strands
            the icon on the wrong side (W8-9/W8-3). The clear control only exists
            when there is something to clear. */}
        <form role="search" onSubmit={submitSearch} className="relative">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Input
            type="search"
            autoComplete="off"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder={t('storefront.searchPlaceholder')}
            aria-label={t('storefront.searchLabel')}
            className="ps-9 pe-11 text-start"
          />
          {searchInput ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('storefront.searchClear')}
              onClick={clearSearch}
              className="absolute end-0 top-1/2 -translate-y-1/2 text-muted-foreground"
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          ) : null}
        </form>
      </header>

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

      <div className="flex items-center justify-between gap-2">
        <p aria-live="polite" className="text-caption tabular-nums text-muted-foreground">
          {productsQuery.isSuccess && total > 0
            ? searchTerm
              ? t('storefront.searchResultsFor', {
                  total: formatNumber(total, lang),
                  term: searchTerm,
                })
              : t('storefront.resultCount', { total: formatNumber(total, lang) })
            : ''}
        </p>

        <FilterChips
          ariaLabel={t('storefront.stockFilterLabel')}
          options={[{ value: STOCK_FILTER, label: t('storefront.inStockOnlyLabel') }]}
          selected={inStockOnly ? [STOCK_FILTER] : []}
          onToggle={() => {
            setInStockOnly((current) => !current);
            setPage(1);
          }}
        />
      </div>

      {productsQuery.isLoading ? (
        <SkeletonGroup variant="card" count={6} />
      ) : productsQuery.isError ? (
        <ErrorState onRetry={() => void productsQuery.refetch()} />
      ) : visibleItems.length === 0 ? (
        <section
          data-testid="catalog-empty"
          className="flex flex-col items-center gap-3 rounded-card border border-border bg-card px-4 py-10 text-center"
        >
          <span className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
            <SearchX className="size-6" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="space-y-1">
            <h2 className="text-section-title text-foreground">
              {hasFilters ? t('storefront.catalogEmptyTitle') : t('storefront.emptyProducts')}
            </h2>
            <p className="text-body text-muted-foreground">{t('storefront.catalogEmptyBody')}</p>
          </div>
          <Button type="button" variant="outline" onClick={clearFilters}>
            {t('storefront.clearFilters')}
          </Button>
        </section>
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
                  showStockCount={shop.showStockCount}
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

          {total > pageSize ? (
            <Pagination
              page={pageNumber}
              pageSize={pageSize}
              total={total}
              onPageChange={setPage}
            />
          ) : (
            // A single page keeps the same footer grammar (`1–8 of 8`) without two
            // dead arrow buttons; `Pagination` itself renders null for one page.
            <p className="text-caption tabular-nums text-muted-foreground">
              {t('common.rangeOf', {
                from: formatNumber(rangeFrom, lang),
                to: formatNumber(rangeTo, lang),
                total: formatNumber(total, lang),
              })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
