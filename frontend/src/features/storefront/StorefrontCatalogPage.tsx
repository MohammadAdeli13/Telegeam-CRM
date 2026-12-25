import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Search, SearchX, Store, X } from '@/shared/ui/icons';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router';
import { ProductCardV2 } from '@/features/storefront/ProductCardV2';
import { buildProductMiniAppLink } from '@/app/tma-entry';
import { apiClient } from '@/shared/api/client';
import { formatNumber, toLatinDigits, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { FilterChips } from '@/shared/ui/filter-chips';
import { FilterSheet, FilterToolbar, type SortOption } from '@/shared/ui/filter-toolbar';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Pagination } from '@/shared/ui/pagination';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { ErrorState } from '@/shared/ui/state-views';
import { Switch } from '@/shared/ui/switch';
import type { components } from '@/types/api';
import type { StorefrontWebContext } from './StorefrontLayout';
import { useStorefrontCart } from './cart-context';
import { useFavoriteProducts, useBackInStock } from './wishlist';
import { FavoriteWebSheet } from './FavoriteWebSheet';

type StorefrontShop = components['schemas']['StorefrontShopDto'];

type SortBy = 'newest' | 'price_asc' | 'price_desc' | 'discount_desc';

/** Page size requested from the API; the footer renders the response's own range. */
const PAGE_SIZE = 20;

/**
 * Wave 9 §3.1 — the catalogue chrome is ONE toolbar row under the search field:
 * a sort menu, a «فیلترها» control with the active-count badge, and the result
 * count as the trailing node. The old shop title / lede / large about CTA left
 * the page body (the chrome's brand link and ≡ menu still own the shop routes);
 * the category chips, sort segments and in-stock chip moved into the shared sheet.
 *
 * Wave 10 A-2 — one slim full-width «معرفی و ارتباط با فروشگاه» strip sits above
 * the search field (below the owner-only return bar) and links to `/s/:slug/about`.
 * It is a control, not the removed name/bio card: same width as the search field,
 * 36 px of paint inside a 44 px hit area, one icon and one direction-aware chevron.
 *
 * State ownership:
 *  - server data  → TanStack Query (`categories`, `products`), never copied into
 *    component state;
 *  - URL state    → `?q=` is owned by this page's own search field and read by
 *    the products query;
 *  - local UI     → `filters` (APPLIED, drives the query), `draft` (the sheet's
 *    working copy), `filtersOpen`, `page`, `sortBy` and the search input.
 *
 * Filter semantics: one category at a time, an in-stock switch, a discounted-only
 * switch (`onSaleOnly`) and inclusive price bounds (`minPrice`/`maxPrice`). The
 * sheet's «اعمال فیلتر» is the ONLY writer of `filters`; «پاکسازی» resets the
 * draft in place so the shopper can review before applying. `activeCount` counts
 * one point per active control, plus one point per non-empty price bound (so a
 * min+max pair counts as two). Every apply/sort resets the page to 1.
 *
 * The empty branch is a designed card with `data-testid="catalog-empty"` — a
 * state a shopper can reason about and recover from, not an `ErrorState`
 * (`role="alert"` is reserved for real failures, acceptance C2-A7).
 */
interface CatalogueFilters {
  /** Global taxonomy leaf id (server Guid) — the only category axis the storefront filters on. */
  globalCategoryId?: string;
  inStockOnly: boolean;
  onSaleOnly: boolean;
  minPrice: string;
  maxPrice: string;
}

const EMPTY_FILTERS: CatalogueFilters = {
  globalCategoryId: undefined,
  inStockOnly: false,
  onSaleOnly: false,
  minPrice: '',
  maxPrice: '',
};

/** A price bound is only meaningful as a finite, non-negative number. */
function parsePriceBound(raw: string): number | undefined {
  const trimmed = toLatinDigits(raw).replace(/[,٬]/g, '').trim();
  if (trimmed === '') {
    return undefined;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function StorefrontCatalogPage() {
  const { t, i18n } = useTranslation();
  const { shopSlug = '' } = useParams();
  const shop = useOutletContext<StorefrontShop & StorefrontWebContext>();
  const { addItem, setQuantity, getQuantity } = useStorefrontCart();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const searchTerm = (searchParams.get('q') ?? '').trim();

  const [filters, setFilters] = useState<CatalogueFilters>(EMPTY_FILTERS);
  const [draft, setDraft] = useState<CatalogueFilters>(EMPTY_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<SortBy>('newest');
  // The field mirrors `?q=`: the URL stays the source of truth, the input only
  // holds what the shopper is typing until the form is submitted.
  const [searchInput, setSearchInput] = useState(searchTerm);

  /**
   * v0.6.0 §1 — wishlist wiring. Public web (`allowPublicWebCatalog`, no
   * `initData`) gets *no* authenticated request: both hooks are disabled there and
   * the heart opens the deep-link sheet instead of writing.
   */
  /** The shell owns the session; the page reads the resolved capability. */
  const wishlistEnabled = shop.wishlistEnabled === true && !shop.webMode;
  const favorites = useFavoriteProducts(shopSlug, wishlistEnabled);
  const backInStock = useBackInStock(shopSlug, wishlistEnabled);
  const [favoriteSheetOpen, setFavoriteSheetOpen] = useState(false);

  useEffect(() => {
    setSearchInput(searchTerm);
  }, [searchTerm]);

  const lang = normalizeLanguage(i18n.language);

  const minPrice = parsePriceBound(filters.minPrice);
  const maxPrice = parsePriceBound(filters.maxPrice);
  // A bound is counted once, whether or not the other end is filled.
  const activeFilterCount =
    (filters.globalCategoryId ? 1 : 0) +
    (filters.inStockOnly ? 1 : 0) +
    (filters.onSaleOnly ? 1 : 0) +
    (minPrice !== undefined ? 1 : 0) +
    (maxPrice !== undefined ? 1 : 0);

  const draftMin = parsePriceBound(draft.minPrice);
  const draftMax = parsePriceBound(draft.maxPrice);
  const priceRangeInvalid = draftMin !== undefined && draftMax !== undefined && draftMin > draftMax;

  // §4.2 — the chip surface is the grouped global-leaf payload: roots are group
  // headers, only childless leaves with active products are clickable chips.
  const categoryGroupsQuery = useQuery({
    queryKey: ['storefront-category-groups', shopSlug],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/storefront/{shopSlug}/category-groups', {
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
      filters.globalCategoryId ?? 'all',
      searchTerm,
      sortBy,
      filters.inStockOnly,
      filters.onSaleOnly,
      minPrice ?? 'any',
      maxPrice ?? 'any',
    ],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/storefront/{shopSlug}/products', {
        params: {
          path: { shopSlug },
          query: {
            globalCategoryId: filters.globalCategoryId,
            q: searchTerm || undefined,
            page,
            pageSize: PAGE_SIZE,
            sortBy,
            inStockOnly: filters.inStockOnly || undefined,
            onSaleOnly: filters.onSaleOnly || undefined,
            minPrice,
            maxPrice,
          },
        },
      });
      if (error || !data) {
        throw new Error('Failed to load products');
      }
      return data;
    },
  });

  const sortOptions: ReadonlyArray<SortOption> = [
    { value: 'newest', label: t('sort.newest') },
    { value: 'price_asc', label: t('sort.priceAsc') },
    { value: 'price_desc', label: t('sort.priceDesc') },
    { value: 'discount_desc', label: t('sort.biggestDiscount') },
  ];

  /**
   * §4.2 (D2) — the chip groups come from the server: `groups[].rootTitleFa` is the
   * section header and every chip is a childless global leaf that actually has
   * active products, carrying its own `activeProductCount`. Depth, ids and ordering
   * are the server's, so no client tree reconstruction happens here.
   */
  const categoryGroups = (categoryGroupsQuery.data?.groups ?? []).map((group) => ({
    rootId: group.rootId,
    title: group.rootTitleFa,
    chips: group.categories.map((chip) => ({
      value: chip.id,
      label: lang === 'en' && chip.nameEn ? chip.nameEn : chip.nameFa,
      count: toNumber(chip.activeProductCount, 0),
    })),
  }));
  const hasChips = categoryGroups.some((group) => group.chips.length > 0);

  const items = productsQuery.data?.items ?? [];
  // The API already applies the filters; the grid repeats them so a stale page
  // fetched before a switch can never render a sold-out or full-price card.
  const visibleItems = items.filter((item) => {
    if (filters.inStockOnly && toNumber(item.stock) <= 0) {
      return false;
    }
    if (filters.onSaleOnly) {
      const itemPrice = toNumber(item.price);
      const compareAt =
        item.compareAtPrice === null || item.compareAtPrice === undefined
          ? null
          : toNumber(item.compareAtPrice);
      if (compareAt === null || compareAt <= itemPrice) {
        return false;
      }
    }
    return true;
  });

  const total = toNumber(productsQuery.data?.total, 0);
  const pageNumber = toNumber(productsQuery.data?.page, 1);
  const pageSize = toNumber(productsQuery.data?.pageSize, PAGE_SIZE);
  const rangeFrom = total === 0 ? 0 : (pageNumber - 1) * pageSize + 1;
  const rangeTo = Math.min(pageNumber * pageSize, total);
  const hasFilters = Boolean(searchTerm || activeFilterCount > 0);

  const resultSummary =
    productsQuery.isSuccess && total > 0
      ? searchTerm
        ? t('storefront.searchResultsFor', {
            total: formatNumber(total, lang),
            term: searchTerm,
          })
        : t('storefront.resultCount', { total: formatNumber(total, lang) })
      : '';

  /** Full reset (the empty-state CTA): applied + draft + `?q=`. */
  const clearFilters = () => {
    setFilters(EMPTY_FILTERS);
    setDraft(EMPTY_FILTERS);
    setPage(1);
    if (searchTerm) {
      void navigate({ pathname: `/s/${shopSlug}`, search: '' }, { replace: true });
    } else {
      // Nothing was filtered (an empty shop, not an over-filtered one): keep the
      // control meaningful by re-reading the catalogue instead of doing nothing.
      void productsQuery.refetch();
    }
  };

  /** The sheet opens on a copy of the applied state, so a cancel changes nothing. */
  const openFilters = () => {
    setDraft(filters);
    setFiltersOpen(true);
  };

  /** «پاکسازی» resets the draft only — nothing reaches the query until apply. */
  const clearDraftFilters = () => {
    setDraft({ ...EMPTY_FILTERS });
  };

  const formatPriceDraft = (value: string) => {
    const parsed = parsePriceBound(value);
    return parsed === undefined ? value : formatNumber(parsed, lang);
  };

  /** «اعمال فیلتر» is the only writer of the applied filter state. */
  const applyFilters = () => {
    const nextMin = parsePriceBound(draft.minPrice);
    const nextMax = parsePriceBound(draft.maxPrice);
    if (nextMin !== undefined && nextMax !== undefined && nextMin > nextMax) {
      return;
    }
    setFilters({
      globalCategoryId: draft.globalCategoryId,
      inStockOnly: draft.inStockOnly,
      onSaleOnly: draft.onSaleOnly,
      minPrice: nextMin !== undefined ? String(nextMin) : '',
      maxPrice: nextMax !== undefined ? String(nextMax) : '',
    });
    setFiltersOpen(false);
    setPage(1);
  };

  const handleSortChange = (next: string) => {
    if (sortOptions.some((option) => option.value === next)) {
      setSortBy(next as SortBy);
      setPage(1);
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
    <div className="w-full max-w-full min-w-0 space-y-3 overflow-x-clip pb-2">
      {/* The shop name is carried by the header brand; a screen-reader h1 keeps the
          route's document outline intact without re-introducing the removed title. */}
      <h1 className="sr-only">{shop.name}</h1>

      <header className="space-y-2">
        {/* Wave 10 A-2 — the About route stays one tap from the catalogue without
            re-introducing the removed name/bio card: a single slim strip, exactly
            the search field's width, directly under the owner return bar and above
            the search field. The anchor keeps the 44 px touch target for the audit
            while the visible strip is 36 px (`h-9`), and the chevron mirrors in
            RTL through `rtl:rotate-180`. */}
        <Link
          to={`/s/${shopSlug}/about`}
          data-testid="catalog-about-link"
          className="flex min-h-11 w-full items-center rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <span className="flex h-9 w-full min-w-0 items-center gap-2 rounded-control border border-border bg-card px-3 text-caption text-foreground transition-colors duration-150 hover:bg-muted motion-reduce:transition-none">
            <Store
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate text-start">
              {t('storefront.aboutTitle')}
            </span>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
        </Link>

        {/* The full search field lives here (the chrome keeps none): the field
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

        {/* Wave 9 §3.1 — one row: sort menu · filters (with active count) · result count. */}
        <FilterToolbar
          sortOptions={sortOptions}
          sortValue={sortBy}
          onSortChange={handleSortChange}
          activeCount={activeFilterCount}
          onOpenFilters={openFilters}
          trailing={
            resultSummary ? (
              <span aria-live="polite" className="block truncate tabular-nums">
                {resultSummary}
              </span>
            ) : undefined
          }
        />
      </header>

      <FilterSheet
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title={t('filters.button')}
        onClear={clearDraftFilters}
        onApply={applyFilters}
        applyDisabled={priceRangeInvalid}
      >
        <div className="space-y-4">
          {hasChips ? (
            <section
              role="group"
              aria-label={t('storefront.categoriesLabel')}
              className="space-y-2"
            >
              <h2 className="text-label text-foreground">{t('filters.category')}</h2>
              {categoryGroups.map((group) =>
                group.chips.length > 0 ? (
                  <div key={group.rootId} className="space-y-1">
                    <h3 className="text-caption text-muted-foreground">
                      <bdi dir="auto">{group.title}</bdi>
                    </h3>
                    <FilterChips
                      mode="single"
                      ariaLabel={group.title}
                      options={group.chips}
                      selected={draft.globalCategoryId ? [draft.globalCategoryId] : []}
                      onToggle={(globalCategoryId) => {
                        setDraft((current) => ({ ...current, globalCategoryId }));
                      }}
                      onClear={() => {
                        setDraft((current) => ({ ...current, globalCategoryId: undefined }));
                      }}
                    />
                  </div>
                ) : null,
              )}
            </section>
          ) : null}

          <div className="space-y-1">
            <div className="flex min-h-11 items-center justify-between gap-2">
              <label htmlFor="catalog-filter-stock" className="text-body text-foreground">
                {t('filters.onlyAvailable')}
              </label>
              <Switch
                id="catalog-filter-stock"
                checked={draft.inStockOnly}
                onCheckedChange={(next) => {
                  setDraft((current) => ({ ...current, inStockOnly: next }));
                }}
                ariaLabel={t('filters.onlyAvailable')}
              />
            </div>
            <div className="flex min-h-11 items-center justify-between gap-2">
              <label htmlFor="catalog-filter-sale" className="text-body text-foreground">
                {t('filters.onlyDiscounted')}
              </label>
              <Switch
                id="catalog-filter-sale"
                checked={draft.onSaleOnly}
                onCheckedChange={(next) => {
                  setDraft((current) => ({ ...current, onSaleOnly: next }));
                }}
                ariaLabel={t('filters.onlyDiscounted')}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="catalog-filter-price-min">{t('filters.priceMin')}</Label>
              <Input
                id="catalog-filter-price-min"
                type="text"
                inputMode="numeric"
                dir="ltr"
                className="text-base tabular-nums"
                value={draft.minPrice}
                onChange={(event) => {
                  setDraft((current) => ({ ...current, minPrice: event.target.value.replace(/[^\d۰-۹٠-٩,]/g, '') }));
                }}
                onBlur={() => setDraft((current) => ({ ...current, minPrice: formatPriceDraft(current.minPrice) }))}
                aria-invalid={priceRangeInvalid || undefined}
              />
            </div>
            <div>
              <Label htmlFor="catalog-filter-price-max">{t('filters.priceMax')}</Label>
              <Input
                id="catalog-filter-price-max"
                type="text"
                inputMode="numeric"
                dir="ltr"
                className="text-base tabular-nums"
                value={draft.maxPrice}
                onChange={(event) => {
                  setDraft((current) => ({ ...current, maxPrice: event.target.value.replace(/[^\d۰-۹٠-٩,]/g, '') }));
                }}
                onBlur={() => setDraft((current) => ({ ...current, maxPrice: formatPriceDraft(current.maxPrice) }))}
                aria-invalid={priceRangeInvalid || undefined}
              />
            </div>
          </div>

          {priceRangeInvalid ? (
            <p role="alert" className="text-caption text-destructive">
              {t('errors.invalid_price_range')}
            </p>
          ) : null}
        </div>
      </FilterSheet>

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
          <div className="grid w-full max-w-full min-w-0 grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {visibleItems.map((product) => {
              const title = lang === 'en' && product.nameEn ? product.nameEn : product.name;
              const stock = toNumber(product.stock);
              const price = toNumber(product.price);
              const compareAtPrice =
                product.compareAtPrice === null || product.compareAtPrice === undefined
                  ? null
                  : toNumber(product.compareAtPrice);
              const quantity = getQuantity(product.id);
              const imageUrl = product.primaryImageUrl ?? shop.defaultProductImageUrl ?? null;
              // ADR-0015 §4: in web mode the card's action leaves the browser,
              // so it never depends on the local cart that cannot check out.
              const orderHref = shop.webMode
                ? (buildProductMiniAppLink(shopSlug, product.shortId) ??
                  shop.orderInTelegramHref ??
                  null)
                : undefined;

              return (
                <ProductCardV2
                  key={product.id}
                  product={{
                    id: product.id,
                    name: title,
                    price,
                    compareAtPrice,
                    currency: shop.currency,
                    imageUrl,
                    stock,
                    hasVariants: product.hasVariants,
                    activeVariantCount: product.activeVariantCount,
                  }}
                  productHref={`/s/${shopSlug}/products/${product.id}`}
                  language={lang}
                  quantityInCart={quantity}
                  showStockCount={shop.showStockCount}
                  lowStockThreshold={toNumber(shop.lowStockThreshold, 0)}
                  orderHref={orderHref}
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
                  favorite={
                    wishlistEnabled || shop.webMode
                      ? {
                          active: favorites.isFavorite(product.id),
                          onToggle: () => {
                            if (shop.webMode) {
                              setFavoriteSheetOpen(true);
                              return;
                            }
                            favorites.toggle(product.id, !favorites.isFavorite(product.id));
                          },
                        }
                      : undefined
                  }
                  notify={
                    wishlistEnabled && stock <= 0
                      ? {
                          active: backInStock.isWaiting(product.id),
                          onToggle: () =>
                            backInStock.toggle(product.id, !backInStock.isWaiting(product.id)),
                        }
                      : undefined
                  }
                />
              );
            })}
          </div>

          {favorites.failure ? (
            <p role="status" className="text-caption text-destructive">
              {t('storefront.wishlist.failed')}
            </p>
          ) : null}
          {backInStock.failure ? (
            <p role="status" className="text-caption text-destructive">
              {t(`storefront.backInStock.${backInStock.failure.message}`)}
            </p>
          ) : null}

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

      {/* Public web: the heart never writes, it explains and deep-links instead. */}
      <FavoriteWebSheet
        open={favoriteSheetOpen}
        onClose={() => setFavoriteSheetOpen(false)}
        href={shop.orderInTelegramHref ?? null}
      />
    </div>
  );
}
