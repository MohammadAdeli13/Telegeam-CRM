import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Boxes,
  Check,
  ChevronDown,
  Copy,
  ImagePlus,
  MoreHorizontal,
  Package,
  QrCode,
  Pencil,
  Plus,
  Search,
  Send,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from '@/shared/ui/icons';
import {
  Suspense,
  lazy,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { z } from 'zod';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, extractProblemCode, problemMessage } from '@/shared/api/client';
import { uploadProductImage } from '@/shared/api/uploads';
import { usePermissions } from '@/features/auth/permissions';
import { DigitalDeliverySection } from '@/features/merchant/digital/DigitalDeliverySection';
import { DigitalProductBadges } from '@/features/merchant/digital/DigitalProductBadges';
import { isSupportedImageFile } from '@/shared/lib/image-file';
import { cn } from '@/shared/lib/cn';
import {
  formatMoney,
  formatNumber,
  getCurrencyUnit,
  toLatinDigits,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/shared/ui/badge';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { ModalDialog } from '@/shared/ui/dialog';
import { FilterChips } from '@/shared/ui/filter-chips';
import { FilterSheet, FilterToolbar } from '@/shared/ui/filter-toolbar';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { MoneyInput } from '@/shared/ui/money-input';
import { Pagination } from '@/shared/ui/pagination';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import { Switch } from '@/shared/ui/switch';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';
import { ProductShareDialog } from './ProductShareDialog';
import {
  usedCategoryKeys,
  useTaxonomyLeaf,
} from './taxonomy-api';
import type { CustomSpecDraftRow } from './custom-specs';
import { customSpecDraftRows, customSpecsPayload, customSpecsValid } from './custom-specs';
import { MerchantUsedCategoriesTab } from './MerchantUsedCategoriesTab';
import type { StructuredDraft } from './TaxonomyFields';
import type { TaxonomySelection } from './TaxonomyFields';
import { ProductQrDialog } from './ProductQrDialog';
import { HistoryIcon, StockHistorySheet } from './StockHistorySheet';
// v0.7.0 — the «گزینهها و تنوع» section shell renders its own labels before the lazy
// panel chunk is requested, so the variants copy rides this (already lazy) route chunk.
import '@/shared/lib/i18n-v070-variants';
import { StickyFormFooter } from '@/shared/ui/sticky-form-footer';

type ProductDto = components['schemas']['ProductDto'];
type ProductImageDto = components['schemas']['ProductImageDto'];

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Product images are picked in bulk, but ten is the most a phone gallery flow can show. */
const MAX_QUEUED_IMAGES = 10;

/** Wave 9 §3.2 — the merchant product list's server-side orderings (`sortBy`). */
const PRODUCT_SORTS = ['newest', 'price_asc', 'price_desc', 'name'] as const;
type ProductSort = (typeof PRODUCT_SORTS)[number];

/**
 * «کم‌موجودی» is the API's `lowStockBelow`; the sheet offers one threshold, so the
 * number lives here instead of leaking into the sheet's copy.
 */
const LOW_STOCK_THRESHOLD = 5;

type ProductStatusFilter = 'all' | 'active' | 'inactive';

/** The four filter axes the sheet edits; the sort lives in the toolbar itself. */
interface ProductFilterDraft {
  status: ProductStatusFilter;
  /** Global taxonomy leaf id (server Guid) — the only category axis the list filters on. */
  globalCategoryId: string | undefined;
  /** The leaf's Persian path, kept beside the id for the picker's own display. */
  globalCategoryPath: string | null;
  onSaleOnly: boolean;
  lowStockOnly: boolean;
}

const EMPTY_PRODUCT_FILTERS: ProductFilterDraft = {
  status: 'all',
  globalCategoryId: undefined,
  globalCategoryPath: null,
  onSaleOnly: false,
  lowStockOnly: false,
};

/** §1.3 — `-N%` run: the sign stays glued to the digits in both directions. */
function discountPercent(price: number, compareAtPrice: number): number {
  if (!(compareAtPrice > 0) || compareAtPrice <= price) {
    return 0;
  }
  return Math.round(((compareAtPrice - price) / compareAtPrice) * 100);
}

/**
 * ADR-0009 §2.4 — the strike price is **derived, never written**.
 *
 * A bulk discount captures the pre-discount price in `discountBasePrice`; a
 * legacy merchandising value lives in `compareAtPrice`. The effective strike is
 * the captured base first, the legacy value second, and only when it is strictly
 * greater than the current price (an equal number is not a discount).
 */
function effectiveStrikePrice(
  price: number,
  product: Pick<ProductDto, 'compareAtPrice' | 'discountBasePrice'>,
): number | null {
  const base = product.discountBasePrice != null ? toNumber(product.discountBasePrice) : null;
  const candidate =
    base ?? (product.compareAtPrice != null ? toNumber(product.compareAtPrice) : null);
  return candidate !== null && candidate > price ? candidate : null;
}

interface QueuedImage {
  id: string;
  file: File;
  previewUrl: string;
}

let queueSequence = 0;

/** Dedupe identity for a selection: the same photo re-picked is not queued twice. */
function queuedImageKey(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

/** Object URL for the thumbnail; jsdom and pre-URL WebViews fall back to an icon. */
function createPreviewUrl(file: File): string {
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      return URL.createObjectURL(file);
    }
  } catch {
    // Non-fatal: the tile renders the placeholder glyph instead.
  }
  return '';
}

function revokePreviewUrl(url: string): void {
  if (!url) {
    return;
  }
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Non-fatal: nothing to clean up on clients without object URLs.
  }
}

/** §6.7 field contract: persistent label, control, one inline hint-or-error slot. */
function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string | null;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-caption text-destructive-soft-foreground">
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

/** ADR-0004 §3.8 disclosure: collapsed by default, local state, never persisted. */
function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-control border border-border">
      <button
        type="button"
        id={`${id}t`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((current) => !current)}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 px-3 text-start text-caption text-foreground"
      >
        <span>{label}</span>
        <ChevronDown
          className={cn('size-4 shrink-0 transition-transform', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>
      <div
        id={id}
        role="region"
        aria-labelledby={`${id}t`}
        hidden={!open}
        className="space-y-3 border-t border-border px-3 py-3"
      >
        {children}
      </div>
    </div>
  );
}

function VisibilityRow({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-control border border-border bg-background px-3 py-1.5">
      <Label htmlFor={id} className="mb-0 cursor-pointer">
        {label}
      </Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} ariaLabel={label} />
    </div>
  );
}

/**
 * The one form shell for every product/category/stock/image surface (ADR §4.2 L2):
 * title, body, a single `Discard`/`Save` footer and one mutation-error slot.
 *
 * W8-5/W8-6 — these editors are `ModalDialog`s, not inline panels. Replacing the tab
 * content used to scroll the page to the form and put the caret in its first field;
 * now the list stays exactly where it is behind the scrim, the overlay arbiter owns
 * scroll lock/Escape/BackButton/focus, and initial focus stays on the dialog container
 * (no field opts into eager focus, so the keyboard opens only when a field is tapped).
 */
function Panel({
  title,
  description,
  error,
  busy,
  submitLabel,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  error?: string | null;
  busy?: boolean;
  submitLabel?: string;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const body = (
    <>
      {children}
      {error ? (
        <p
          role="status"
          className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-caption text-destructive-soft-foreground"
        >
          {error}
        </p>
      ) : null}
      <StickyFormFooter className="grid grid-cols-2 gap-3 pt-1">
        <Button type="button" variant="outline" onClick={onClose} className="min-h-11 w-full">
          {t('common.discard')}
        </Button>
        {submitLabel ? (
          <Button type="submit" disabled={busy} className="min-h-11 w-full">
            {busy ? t('common.saving') : submitLabel}
          </Button>
        ) : null}
      </StickyFormFooter>
    </>
  );

  return (
    <ModalDialog
      open
      title={title}
      description={description}
      onClose={onClose}
      className="pb-0 sm:pb-0"
    >
      {onSubmit ? (
        <form onSubmit={onSubmit} className="space-y-3" noValidate>
          {body}
        </form>
      ) : (
        <div className="space-y-3">{body}</div>
      )}
    </ModalDialog>
  );
}

/**
 * §2.3 — the ONE product action surface. The catalogue row and the category-products
 * sheet both render this block, so a product behaves identically wherever it is listed:
 * edit (the product form sheet), stock, images, «حذف تخفیف» (only when one is set) and
 * the «⋯» sheet (copy link / QR / prepared post / delete). Extracted, not duplicated —
 * the list is the single source of the markup and both surfaces share it.
 */
function ProductActions({
  product,
  clearingDiscountId,
  onEdit,
  onStock,
  onImages,
  onClearDiscount,
  onMore,
}: {
  product: ProductDto;
  clearingDiscountId: string | null;
  onEdit: (product: ProductDto) => void;
  onStock: (product: ProductDto) => void;
  onImages: (product: ProductDto) => void;
  onClearDiscount: (product: ProductDto) => void;
  onMore: (product: ProductDto) => void;
}) {
  const { t } = useTranslation();
  // The row surface carries three different codes; each button asks for its own.
  const { can } = usePermissions();
  const canManageProducts = can('products.manage');
  const canManageStock = can('stock.manage');
  const canDiscounts = can('discounts.manage');
  return (
    <div className="mt-2 flex items-center gap-1">
      {canManageProducts ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-w-0 flex-1 px-2"
          aria-label={t('merchant.catalog.editProduct')}
          onClick={() => onEdit(product)}
        >
          <Pencil className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{t('merchant.catalog.editAction')}</span>
        </Button>
      ) : null}
      {canManageStock ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-w-0 flex-1 px-2"
          onClick={() => onStock(product)}
        >
          <Boxes className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{t('merchant.catalog.stockAction')}</span>
        </Button>
      ) : null}
      {canManageProducts ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-w-0 flex-1 px-2"
          aria-label={t('merchant.catalog.manageImagesShort')}
          onClick={() => onImages(product)}
        >
          <ImagePlus className="size-4 shrink-0" aria-hidden="true" />
          {/* F4/review B3 — the full label is the accessible name; the visible slot stays
              short so it never truncates at 375 px. */}
          <span className="truncate">{t('merchant.catalog.manageImagesShort')}</span>
        </Button>
      ) : null}
      {product.discountBasePrice != null && canDiscounts ? (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="shrink-0"
          aria-label={t('merchant.discounts.clear')}
          aria-busy={clearingDiscountId === product.id}
          disabled={clearingDiscountId === product.id}
          onClick={() => onClearDiscount(product)}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="shrink-0"
        aria-label={`${t('merchant.catalog.moreActions')}: ${product.name}`}
        aria-haspopup="dialog"
        onClick={() => onMore(product)}
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

export function MerchantProductsPage() {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  // v0.8.0 §7.2 — the one gate. Products/stock/discounts are three independent
  // codes: a stock clerk may hold `stock.manage` without `products.manage`, so
  // the quantity editor stays painted while the add/edit controls do not.
  const { can } = usePermissions();
  const canManageProducts = can('products.manage');
  const canManageStock = can('stock.manage');
  const canDiscounts = can('discounts.manage');
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);
  const shop = session?.activeTenant;
  const tenantKey = shop?.id ?? 'none';
  const currency = shop?.currency ?? 'IRT';
  const fallbackImage = shop?.defaultProductImageUrl ?? null;

  const [searchTerm, setSearchTerm] = useState('');
  const [activeTab, setActiveTab] = useState<'products' | 'categories'>('products');
  const [categoryFilter, setCategoryFilter] = useState<string | undefined>(undefined); // globalCategoryId leaf filter
  const [filterCategoryPath, setFilterCategoryPath] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ProductStatusFilter>('all');
  const [sortBy, setSortBy] = useState<ProductSort>('newest');
  const [onSaleOnly, setOnSaleOnly] = useState(false);
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [page, setPage] = useState(1);
  /** `null` = the sheet is closed; otherwise the four axes being edited, uncommitted. */
  const [filterDraft, setFilterDraft] = useState<ProductFilterDraft | null>(null);

  const [productSheet, setProductSheet] = useState<{ editing: ProductDto | null } | null>(null);
  // The shop can hold more than one page per category (the API caps pageSize at 100), so the
  // sheet pages instead of silently truncating: `hasNextPage` walks `total` from the response.
  const [stockProduct, setStockProduct] = useState<ProductDto | null>(null);
  const [imagesProduct, setImagesProduct] = useState<ProductDto | null>(null);
  /** W6-7 — the row whose «⋯» sheet is open (manage images / copy link / delete). */
  const [menuProduct, setMenuProduct] = useState<ProductDto | null>(null);
  /** b7 §2.5 — the product whose stock-movement sheet is open. */
  const [historyProduct, setHistoryProduct] = useState<ProductDto | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProductDto | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  /** W5.2 — the row whose prepared channel post is open. */
  const [channelPostProduct, setChannelPostProduct] = useState<ProductDto | null>(null);
  const [qrProduct, setQrProduct] = useState<ProductDto | null>(null);
  /** W4 — the row whose «حذف تخفیف» request is in flight. */
  const [clearingDiscountId, setClearingDiscountId] = useState<string | null>(null);

  /** The shop slug addresses the public QR PNG and the copy-link URL. */
  const shopSlug = shop?.slug ?? '';

  const productsQuery = useQuery({
    queryKey: [
      'merchant',
      tenantKey,
      'products',
      page,
      categoryFilter ?? 'all',
      statusFilter,
      sortBy,
      onSaleOnly,
      lowStockOnly,
      searchTerm.trim(),
    ],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products', {
        params: {
          query: {
            page,
            pageSize: 20,
            globalCategoryId: categoryFilter,
            q: searchTerm.trim() || undefined,
            isActive: statusFilter === 'all' ? undefined : statusFilter === 'active',
            sortBy,
            // Wave 9 §3.2 — the two boolean axes; an unset switch omits its param
            // so the request stays byte-for-byte the pre-Wave-9 one.
            onSaleOnly: onSaleOnly || undefined,
            lowStockBelow: lowStockOnly ? LOW_STOCK_THRESHOLD : undefined,
          },
        },
      });
      if (error || !data) {
        throw new Error('Failed to load products');
      }
      return data;
    },
  });

  // F2.2 — a draft's duplicate badge links here as `?product=<id>`. Open that
  // product's prepared channel post once it is in the loaded page, then drop the
  // param so closing the dialog cannot re-open it on the next render.
  const [searchParams, setSearchParams] = useSearchParams();
  const focusProductId = searchParams.get('product');
  useEffect(() => {
    if (!focusProductId || productsQuery.isLoading || !productsQuery.data) {
      return;
    }
    const match = productsQuery.data.items.find((item) => item.id === focusProductId);
    if (match) {
      setChannelPostProduct(match);
    } else {
      setBanner(t('errors.product_not_found'));
    }
    setSearchParams({}, { replace: true });
  }, [focusProductId, productsQuery.isLoading, productsQuery.data, setSearchParams, t]);

  /** The four axes live in one draft so the sheet can be «پاک‌سازی»d before «اعمال». */
  const committedFilters: ProductFilterDraft = {
    status: statusFilter,
    globalCategoryId: categoryFilter,
    globalCategoryPath: filterCategoryPath,
    onSaleOnly,
    lowStockOnly,
  };
  const activeFilterCount = [
    statusFilter !== 'all',
    categoryFilter !== undefined,
    onSaleOnly,
    lowStockOnly,
  ].filter(Boolean).length;

  const commitFilters = (next: ProductFilterDraft) => {
    setStatusFilter(next.status);
    setCategoryFilter(next.globalCategoryId);
    setFilterCategoryPath(next.globalCategoryPath);
    setOnSaleOnly(next.onSaleOnly);
    setLowStockOnly(next.lowStockOnly);
    setPage(1);
  };

  const sortOptions = PRODUCT_SORTS.map((value) => ({
    value,
    label:
      value === 'newest'
        ? t('sort.newest')
        : value === 'price_asc'
          ? t('sort.priceAsc')
          : value === 'price_desc'
            ? t('sort.priceDesc')
            : // `sort.name` is not in the locale yet (the merchant lane may not edit
              // it); the product-name ordering is the Persian `Name` column, so the
              // catalog's own label reads correctly until the key lands.
              i18n.exists('sort.name')
              ? t('sort.name')
              : t('merchant.catalog.nameFaLabel'),
  }));

  const deleteProductMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/products/{id}', {
        params: { path: { id } },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      setBanner(null);
      setPendingDelete(null);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
      void queryClient.invalidateQueries({ queryKey: usedCategoryKeys(tenantKey) });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'kpi-products'] });
    },
    onError: (error) => {
      triggerHaptic('error');
      setPendingDelete(null);
      setBanner(
        extractProblemCode(error) === 'product_in_use'
          ? t('merchant.catalog.deleteProductInUse')
          : problemMessage(error, t),
      );
    },
  });

  const openProductSheet = (editing: ProductDto | null) => {
    setBanner(null);
    setProductSheet({ editing });
  };

  /**
   * W4 — «حذف تخفیف» on a single row. Same endpoint the bulk page uses, one id and
   * `clear`; the server restores `DiscountBasePrice` into `Price` and rolls the base back.
   */
  const clearRowDiscount = async (product: ProductDto) => {
    setClearingDiscountId(product.id);
    setBanner(null);
    try {
      const { error } = await apiClient.POST('/api/v1/merchant/products/discount', {
        body: { productIds: [product.id], mode: 'clear', value: null },
      });
      if (error) {
        throw error;
      }
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
    } catch (error) {
      triggerHaptic('error');
      setBanner(problemMessage(error, t));
    } finally {
      setClearingDiscountId(null);
    }
  };

  const copyLink = async (product: ProductDto) => {
    if (!product.miniAppProductUrl) {
      return;
    }
    const ok = await copyTextToClipboard(product.miniAppProductUrl);
    if (!ok) {
      triggerHaptic('error');
      setBanner(t('merchant.copyFailed'));
      return;
    }
    triggerHaptic('success');
    setBanner(null);
    setCopiedId(product.id);
    window.setTimeout(() => {
      setCopiedId((current) => (current === product.id ? null : current));
    }, 2200);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-page-title text-foreground">{t('merchant.catalog.title')}</h1>

        <div className="flex items-center gap-2">
          {canDiscounts ? (
            <Button asChild variant="outline" size="sm">
              <Link to="/merchant/discounts">
                <Tag className="size-4 shrink-0" aria-hidden="true" />
                <span>{t('merchant.discounts.title')}</span>
              </Link>
            </Button>
          ) : null}

          {canManageProducts ? (
            <Button type="button" size="sm" onClick={() => openProductSheet(null)}>
              <Plus className="size-4" aria-hidden="true" />
              <span>{t('merchant.catalog.newProduct')}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {banner ? (
        <p
          role="status"
          className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-caption text-destructive-soft-foreground"
        >
          {banner}
        </p>
      ) : null}

      <p role="status" className="sr-only">
        {copiedId ? t('merchant.linkCopied') : ''}
      </p>

      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value === 'categories' ? 'categories' : 'products')}>
        <TabsList aria-label={t('merchant.catalog.title')}>
          <TabsTrigger value="products">{t('merchant.catalog.tabProducts')}</TabsTrigger>
          <TabsTrigger value="categories">{t('taxonomy.usedCategories.tab')}</TabsTrigger>
        </TabsList>

        <TabsContent value="categories">
          <MerchantUsedCategoriesTab
            tenantKey={tenantKey}
            onSelect={(category) => {
              setCategoryFilter(category.globalCategoryId);
              setFilterCategoryPath(category.pathFa);
              setSearchTerm('');
              setStatusFilter('all');
              setOnSaleOnly(false);
              setLowStockOnly(false);
              setPage(1);
              setActiveTab('products');
            }}
          />
        </TabsContent>

        <TabsContent value="products">
      <div className="space-y-3">
          {/* Wave 9 §3.3 — one search field, one clear control of the page's own
              (the base layer hides the WebView's `::-webkit-search-cancel-button`).
              No `dir="auto"`: the field inherits the page direction, and
              `text-start` keeps the placeholder beside the leading glyph. */}
          <div className="relative">
            <Search
              className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={searchTerm}
              onChange={(event) => {
                setSearchTerm(event.target.value);
                setPage(1);
              }}
              placeholder={t('merchant.catalog.searchProducts')}
              aria-label={t('common.search')}
              className="ps-9 pe-11 text-start"
            />
            {searchTerm ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('orders.searchClear')}
                onClick={() => {
                  setSearchTerm('');
                  setPage(1);
                }}
                className="absolute end-0 top-1/2 -translate-y-1/2 text-muted-foreground"
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            ) : null}
          </div>

          {/* Wave 9 §3.2 — the status row and the category chips collapsed into the
              one shared toolbar: a sort menu, one «فیلترها» control carrying the
              active-filter count, and the result count. The list starts directly
              under this row — no empty band, no second filter strip. */}
          <FilterToolbar
            sortOptions={sortOptions}
            sortValue={sortBy}
            onSortChange={(value) => {
              triggerHaptic('selection');
              setSortBy(value as ProductSort);
              setPage(1);
            }}
            activeCount={activeFilterCount}
            onOpenFilters={() => setFilterDraft(committedFilters)}
            trailing={
              productsQuery.data
                ? t('common.itemsCount', {
                    count: formatNumber(productsQuery.data.total, lang),
                  })
                : undefined
            }
          />

          {productsQuery.isLoading ? (
            <LoadingState rows={3} />
          ) : productsQuery.isError ? (
            <ErrorState onRetry={() => void productsQuery.refetch()} />
          ) : !productsQuery.data || productsQuery.data.items.length === 0 ? (
            <EmptyState
              icon={<Package className="size-6" aria-hidden="true" />}
              description={t('merchant.catalog.emptyProducts')}
              action={
                <Button type="button" size="sm" onClick={() => openProductSheet(null)}>
                  <Plus className="size-4" aria-hidden="true" />
                  <span>{t('merchant.catalog.newProduct')}</span>
                </Button>
              }
            />
          ) : (
            <>
              <ul className="space-y-2.5">
                {productsQuery.data.items.map((product) => {
                  const stock = toNumber(product.stock);
                  const thumb = product.primaryImageUrl ?? fallbackImage;
                  const price = toNumber(product.price);
                  // ADR-0009 §2.4 — the derived strike (`discountBasePrice` first,
                  // the legacy compare-at second) drives both the struck run and
                  // the percent pill, so a bulk discount is visible on the row.
                  const strike = effectiveStrikePrice(price, product);
                  const discount = strike === null ? 0 : discountPercent(price, strike);
                  return (
                    <li
                      key={product.id}
                      className="rounded-control border border-border bg-card p-3"
                    >
                      <div className="flex items-start gap-3">
                        <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-control bg-muted">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={product.name}
                              loading="lazy"
                              className="size-full object-cover"
                            />
                          ) : (
                            <Package className="size-5 text-muted-foreground" aria-hidden="true" />
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <h2 className="truncate text-card-title font-semibold text-foreground">
                            {product.name}
                          </h2>
                          {/* BiDi: the money run and the category run are siblings of a
                              wrapping row, each isolated — «VPN · تومان ۵۰۰,۰۰۰» can never form.
                              The money run must NOT carry `dir="ltr"`: the fa currency unit is
                              appended after the digits, and an LTR base paints the unit to the
                              right of the number, which reads as «تومان ۵۰۰,۰۰۰». `<bdi>` isolates
                              the run and keeps the paragraph's RTL order (number first). */}
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <bdi className="tabular-nums whitespace-nowrap text-base font-bold text-foreground">
                              {formatMoney(product.price, currency, lang)}
                            </bdi>
                            {/* Wave 9 §2 — a discounted row reads current price, then the
                                struck-through previous one, then the `-N%` pill. Every run
                                is its own `<bdi>` so «۱۲,۰۰۰ تومان» and «۱۰,۰۰۰ تومان» can
                                never merge into one bidi paragraph, and the badge is the
                                subtle shared pill (border + soft tint), never a filled CTA. */}
                            {strike !== null ? (
                              <>
                                <bdi className="tabular-nums whitespace-nowrap text-caption text-muted-foreground line-through">
                                  {formatMoney(strike, currency, lang)}
                                </bdi>
                                <Badge variant="success" className="whitespace-nowrap">
                                  <bdi dir="ltr" className="tabular-nums">
                                    {`-${formatNumber(discount, lang)}%`}
                                  </bdi>
                                </Badge>
                              </>
                            ) : null}
                            <Badge variant="secondary" className="whitespace-nowrap">
                              <bdi dir="auto">{product.globalCategoryPathFa ?? product.globalCategorySlug}</bdi>
                            </Badge>
                            <Badge
                              variant={stock > 0 ? 'success' : 'destructive'}
                              className="whitespace-nowrap"
                            >
                              <span>{t('merchant.catalog.stockLabel')}</span>
                              <span className="tabular-nums">{formatNumber(stock, lang)}</span>
                            </Badge>
                            <Badge
                              variant={product.isActive ? 'default' : 'secondary'}
                              className="whitespace-nowrap"
                            >
                              {product.isActive ? t('common.active') : t('common.inactive')}
                            </Badge>
                            {product.discountBasePrice != null ? (
                              <Badge variant="success" className="whitespace-nowrap">
                                {t('merchant.discounts.active')}
                              </Badge>
                            ) : null}
                            {/* v0.6.0 F2a — «تحویل خودکار» plus the amber empty-pool
                                warning. The badge reads the product's own config route
                                (the list DTO carries no digital fields). */}
                            <DigitalProductBadges tenantKey={tenantKey} productId={product.id} />
                          </div>
                        </div>
                      </div>

                      <ProductActions
                        product={product}
                        clearingDiscountId={clearingDiscountId}
                        onEdit={openProductSheet}
                        onStock={setStockProduct}
                        onImages={setImagesProduct}
                        onClearDiscount={(target) => void clearRowDiscount(target)}
                        onMore={setMenuProduct}
                      />
                    </li>
                  );
                })}
              </ul>

              <Pagination
                page={toNumber(productsQuery.data.page, 1)}
                pageSize={toNumber(productsQuery.data.pageSize, 20)}
                total={toNumber(productsQuery.data.total, 0)}
                onPageChange={setPage}
              />
            </>
          )}

          {/* Wave 9 §3.2 — status, category, «فقط تخفیف‌دار» and «کم‌موجودی» in the one
              shared sheet. The draft is committed by «اعمال فیلتر»; «پاک‌سازی» commits
              the empty set at once (so the list behind the scrim already matches the
              reset controls) and stays open for a different pick. */}
          <FilterSheet
            open={filterDraft !== null}
            onClose={() => setFilterDraft(null)}
            title={t('filters.button')}
            // QA L3 — same contract as the catalogue: «پاک‌سازی» resets the draft only.
            onClear={() => setFilterDraft(EMPTY_PRODUCT_FILTERS)}
            onApply={() => {
              if (filterDraft) {
                commitFilters(filterDraft);
              }
              setFilterDraft(null);
            }}
          >
            {filterDraft ? (
              <div className="space-y-4 pb-2">
                <div className="space-y-2">
                  <h3 className="text-label text-foreground">{t('filters.status')}</h3>
                  <FilterChips<ProductStatusFilter>
                    mode="single"
                    ariaLabel={t('filters.status')}
                    options={[
                      { value: 'active', label: t('common.active') },
                      { value: 'inactive', label: t('common.inactive') },
                    ]}
                    selected={filterDraft.status === 'all' ? [] : [filterDraft.status]}
                    onClear={() => setFilterDraft({ ...filterDraft, status: 'all' })}
                    onToggle={(status) => setFilterDraft({ ...filterDraft, status })}
                  />
                </div>

                <div className="space-y-2">
                  {/* §7.1 — the list filters on a global taxonomy leaf; the legacy
                      tenant-category chip row is gone, so nothing here sends `categoryId`. */}
                  <Suspense
                    fallback={
                      <p role="status" className="text-caption text-muted-foreground">
                        {t('taxonomy.loading')}
                      </p>
                    }
                  >
                    <LazyTaxonomyPicker
                      value={filterDraft.globalCategoryId ?? null}
                      displayPath={filterDraft.globalCategoryPath}
                      onChange={(selection) =>
                        setFilterDraft({
                          ...filterDraft,
                          globalCategoryId: selection?.id,
                          globalCategoryPath: selection?.pathFa ?? null,
                        })
                      }
                    />
                  </Suspense>
                  {filterDraft.globalCategoryId ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-11"
                      onClick={() =>
                        setFilterDraft({ ...filterDraft, globalCategoryId: undefined, globalCategoryPath: null })
                      }
                    >
                      {t('filters.clear')}
                    </Button>
                  ) : null}
                </div>

                <div className="space-y-2">
                  <VisibilityRow
                    id="product-filter-on-sale"
                    label={t('filters.onlyDiscounted')}
                    checked={filterDraft.onSaleOnly}
                    onChange={(next) => setFilterDraft({ ...filterDraft, onSaleOnly: next })}
                  />
                  <VisibilityRow
                    id="product-filter-low-stock"
                    label={t('filters.lowStock')}
                    checked={filterDraft.lowStockOnly}
                    onChange={(next) => setFilterDraft({ ...filterDraft, lowStockOnly: next })}
                  />
                </div>
              </div>
            ) : null}
          </FilterSheet>
      </div>
        </TabsContent>
      </Tabs>

      {/* W8-5/W8-6 — the three product editors and the category editor are modals: the
          list above stays mounted (and unmoved) behind the scrim, and each field keeps
          its `Label`/validation/mutation wiring. Only one can be open at a time because
          every trigger lives behind the scrim of the open one. */}
      {productSheet && canManageProducts ? (
        <ProductPanel
          tenantKey={tenantKey}
          currency={currency}
          editing={productSheet.editing}
          onClose={() => setProductSheet(null)}
        />
      ) : null}

      {stockProduct && canManageStock ? (
        <StockPanel
          tenantKey={tenantKey}
          product={stockProduct}
          onHistory={() => {
            // The stock panel is a z-50 Dialog while StockHistorySheet is a
            // z-40 BottomSheet, so leaving the panel mounted buries the
            // history sheet underneath it (elementFromPoint hits the panel).
            // Swap sheets instead of stacking them.
            setStockProduct(null);
            setHistoryProduct(stockProduct);
          }}
          onClose={() => setStockProduct(null)}
        />
      ) : null}

      {imagesProduct && canManageProducts ? (
        <ImagesPanel
          tenantKey={tenantKey}
          product={imagesProduct}
          onClose={() => setImagesProduct(null)}
        />
      ) : null}


      <ConfirmDialog
        open={pendingDelete !== null}
        title={t('merchant.catalog.deleteProductTitle')}
        description={
          pendingDelete ? t('merchant.catalog.confirmDeleteProduct', { name: pendingDelete.name }) : ''
        }
        confirmLabel={t('common.delete')}
        busy={deleteProductMutation.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) {
            return;
          }
          deleteProductMutation.mutate(pendingDelete.id);
        }}
      />

      {/* W6-7 — the per-row «⋯» sheet. Manage images, copy link, and a
          visually separated destructive delete (delete still confirms). */}
      <BottomSheet
        open={menuProduct !== null}
        onClose={() => setMenuProduct(null)}
        title={menuProduct?.name ?? ''}
      >
        <div className="space-y-2 pb-2">
          {canManageStock ? (
            <Button
              type="button"
              variant="outline"
              className="w-full justify-start"
              onClick={() => {
                setHistoryProduct(menuProduct);
                setMenuProduct(null);
              }}
            >
              <HistoryIcon className="size-4 shrink-0" />
              <span className="truncate">{t('merchant.catalog.stockHistoryAction')}</span>
            </Button>
          ) : null}

          <Button
            type="button"
            variant="outline"
            className="w-full justify-start"
            disabled={!menuProduct?.miniAppProductUrl}
            onClick={() => {
              if (menuProduct) {
                void copyLink(menuProduct);
              }
            }}
          >
            {menuProduct && copiedId === menuProduct.id ? (
              <Check className="size-4 shrink-0 text-success-foreground" aria-hidden="true" />
            ) : (
              <Copy className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {menuProduct && copiedId === menuProduct.id
                ? t('merchant.linkCopied')
                : t('merchant.catalog.copyProductLink')}
            </span>
          </Button>

          <Button
            type="button"
            variant="outline"
            className="w-full justify-start"
            disabled={!menuProduct?.isActive || !menuProduct?.shortId}
            onClick={() => {
              if (!menuProduct) return;
              setQrProduct(menuProduct);
              setMenuProduct(null);
            }}
          >
            <QrCode className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span>{t('merchant.catalog.productQr')}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            className="w-full justify-start"
            disabled={!menuProduct?.isActive || !menuProduct?.shortId}
            onClick={() => {
              if (!menuProduct) return;
              setChannelPostProduct(menuProduct);
              setMenuProduct(null);
            }}
          >
            <Send className="size-4 shrink-0" aria-hidden="true" />
            <span>{t('merchant.catalog.preparedProductPost')}</span>
          </Button>

          {canManageProducts ? (
            <div className="mt-2 border-t border-border pt-2">
              <Button
                type="button"
                variant="ghost"
                className="w-full justify-start text-destructive-soft-foreground"
                onClick={() => {
                  if (!menuProduct) {
                    return;
                  }
                  setPendingDelete(menuProduct);
                  setMenuProduct(null);
                }}
              >
                <Trash2 className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{t('merchant.catalog.deleteProductTitle')}</span>
              </Button>
            </div>
          ) : null}
        </div>
      </BottomSheet>

      {historyProduct && canManageStock ? (
        <StockHistorySheet
          key={historyProduct.id}
          product={historyProduct}
          tenantKey={tenantKey}
          onClose={() => setHistoryProduct(null)}
        />
      ) : null}

      <ProductQrDialog product={qrProduct} shopSlug={shopSlug} onClose={() => setQrProduct(null)} />
      <ProductShareDialog
        product={channelPostProduct}
        onClose={() => setChannelPostProduct(null)}
      />
    </div>
  );
}

const productSchema = z
  .object({
    /** Authoritative global taxonomy leaf id (server Guid, PR-1c). */
    globalCategoryId: z.string().min(1),
    name: z.string().trim().min(2).max(200),
    nameEn: z.string().trim().max(200),
    price: z
      .string()
      .trim()
      .refine((v) => {
        const normalized = toLatinDigits(v);
        return normalized.length > 0 && !Number.isNaN(Number(normalized)) && Number(normalized) >= 0;
      }),
    sku: z.string(),
    /** §2.9 — optional merchant-only purchase cost; empty clears it, `0` is a real value. */
    costPrice: z
      .string()
      .trim()
      .refine((v) => {
        const normalized = toLatinDigits(v).trim();
        return normalized === '' || (!Number.isNaN(Number(normalized)) && Number(normalized) >= 0);
      }),
    stock: z
      .string()
      .trim()
      .refine((v) => /^\d+$/.test(toLatinDigits(v))),
    description: z.string().max(4000),
    isActive: z.boolean(),
  });

type ProductFormValues = z.infer<typeof productSchema>;

/** `''` → null, otherwise the parsed number (the schema proves it is a valid one). */
function parsedOptionalNumber(raw: string): number | null {
  const normalized = toLatinDigits(raw).trim();
  if (normalized === '') {
    return null;
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/** §2.9 — the inventory key cap, mirrored from the server validator. */
const SKU_MAX_LENGTH = 64;

function ProductPanel({
  tenantKey,
  currency,
  editing,
  onClose,
}: {
  tenantKey: string;
  currency: string;
  editing: ProductDto | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);
  const currencyUnit = getCurrencyUnit(currency, lang);
  const [serverError, setServerError] = useState<string | null>(null);
  const [taxonomyTouched, setTaxonomyTouched] = useState(false);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(editing?.globalCategorySlug ?? null);
  const [displayPath, setDisplayPath] = useState<string | null>(editing?.globalCategoryPathFa ?? null);
  const [structuredValues, setStructuredValues] = useState<StructuredDraft>(() =>
    Object.fromEntries(
      (editing?.structuredAttributeValues ?? []).flatMap((item) => {
        const slot =
          item.dataType === 'select'
            ? item.optionCode
              ? { optionCode: item.optionCode }
              : item.customText
                ? { customText: item.customText }
                : null
            : item.dataType === 'number'
              ? item.numberValue == null
                ? null
                : { numberValue: Number(item.numberValue) }
              : item.dataType === 'boolean'
                ? item.booleanValue == null
                  ? null
                  : { booleanValue: item.booleanValue }
                : item.textValue
                  ? { textValue: item.textValue }
                  : null;
        return slot ? [[item.attributeCode, slot] as const] : [];
      }),
    ),
  );
  const [structuredEpoch, setStructuredEpoch] = useState(0);
  const [customSpecs, setCustomSpecs] = useState<CustomSpecDraftRow[]>(() =>
    customSpecDraftRows(editing?.customSpecifications ?? []),
  );
  const [customSpecsTouched, setCustomSpecsTouched] = useState(false);
  const [customSpecsAttempted, setCustomSpecsAttempted] = useState(false);

  const {
    register,
    watch,
    setValue,
    setError,
    clearErrors,
    handleSubmit,
    formState: { errors },
  } = useForm<ProductFormValues>({
    resolver: zodResolver(productSchema),
    defaultValues: {
      globalCategoryId: editing?.globalCategoryId ?? '',
      name: editing?.name ?? '',
      nameEn: editing?.nameEn ?? '',
      price: editing ? String(toNumber(editing.price)) : '',
      sku: editing?.sku ?? '',
      costPrice: editing?.costPrice != null ? String(toNumber(editing.costPrice)) : '',
      stock: editing ? String(toNumber(editing.stock)) : '0',
      description: editing?.description ?? '',
      isActive: editing ? editing.isActive : true,
    },
  });

  // v0.7.0 — the merchant product DTO carries no variant flag (`api.d.ts` has
  // `hasVariants` only on the storefront DTOs), so the form asks the variant list.
  // Same queryKey as the editor panel, so opening it reuses this cache entry.
  const variantsQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'product-variants', editing?.id ?? ''],
    enabled: Boolean(editing?.id),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products/{id}/variants', {
        params: { path: { id: editing?.id ?? '' } },
      });
      if (error || !data) {
        throw error ?? new Error('variants_list_failed');
      }
      return data;
    },
  });
  const hasVariants = (variantsQuery.data?.length ?? 0) > 0;

  // §5.3 — a taxonomy attribute already used as an active variant axis is managed
  // by Variants, never by the single-value spec editor.
  const axesQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'product-variant-axes', editing?.id ?? ''],
    enabled: Boolean(editing?.id && selectedSlug),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products/{id}/variants/preset-axes', {
        params: { path: { id: editing?.id ?? '' } },
      });
      if (error || !data) {
        throw error ?? new Error('preset_axes_failed');
      }
      return data;
    },
  });
  const variantAxisCodes = (axesQuery.data?.axes ?? []).map((axis) => axis.attributeCode);

  const leafQuery = useTaxonomyLeaf(selectedSlug);
  const allowCustomAttributes = leafQuery.data?.allowCustomAttributes === true;
  const isOtherProducts = leafQuery.data?.slug === 'other-products';

  const pickLeaf = (selection: TaxonomySelection) => {
    setValue('globalCategoryId', selection.id, { shouldDirty: true });
    clearErrors('globalCategoryId');
    setSelectedSlug(selection.slug);
    setDisplayPath(selection.pathFa);
    setTaxonomyTouched(true);
    setStructuredValues({});
    setStructuredEpoch((epoch) => epoch + 1);
    setCustomSpecs([]);
    setCustomSpecsTouched(true);
    setCustomSpecsAttempted(false);
  };

  /** «سایر کالاها» replaces the legacy `Unlink`: the locked catch-all leaf. */
  const switchToOtherProducts = async () => {
    const { getTaxonomyLeaf } = await import('./taxonomy-api');
    const leaf = await getTaxonomyLeaf('other-products');
    pickLeaf({ id: leaf.id, slug: leaf.slug, pathFa: leaf.pathFa });
  };

  const mutation = useMutation({
    mutationFn: async (values: ProductFormValues) => {
      const sku = values.sku.trim();
      const costPrice = parsedOptionalNumber(values.costPrice);
      // An aborted «custom value» pick leaves an empty `customText` slot in the
      // editor state; never ship a blank slot to the API.
      const structuredAttributeValues = Object.entries(structuredValues)
        .filter(([, slot]) =>
          Object.values(slot).some((value) => value !== undefined && value !== null && value !== ''),
        )
        .map(([attributeCode, slot]) => ({ attributeCode, ...slot }));
      const customSpecifications = customSpecsTouched ? customSpecsPayload(customSpecs) : null;
      const body = {
        name: values.name,
        nameEn: values.nameEn || null,
        description: values.description.trim() || null,
        price: Number(toLatinDigits(values.price)),
        isActive: values.isActive,
        // v0.11.0 — `globalCategoryId` is required on create and update; an
        // untouched edit re-sends the product's current leaf.
        globalCategoryId: values.globalCategoryId,
        ...(taxonomyTouched ? { structuredAttributeValues } : {}),
      };

      // §2.5 — absent keeps, a value sets, and an explicit clear is its own flag: a SKU or
      // cost is **never** sent together with its clear flag. `0` is a real cost price.
      // `UpdateProductRequest` has no `stock`: inventory moves only through the
      // stock-adjust sheet, so the PATCH body never carries it.
      const result = editing
        ? await apiClient.PATCH('/api/v1/merchant/products/{id}', {
            params: { path: { id: editing.id } },
            body: {
              ...body,
              ...(sku ? { sku } : editing.sku ? { clearSku: true } : {}),
              ...(costPrice !== null
                ? { costPrice }
                : editing.costPrice != null
                  ? { clearCostPrice: true }
                  : {}),
              ...(customSpecifications ? { customSpecifications } : {}),
            },
          })
        : await apiClient.POST('/api/v1/merchant/products', {
            body: {
              ...body,
              structuredAttributeValues,
              stock: Math.max(0, Number.parseInt(toLatinDigits(values.stock), 10) || 0),
              ...(sku ? { sku } : {}),
              ...(costPrice !== null ? { costPrice } : {}),
              ...(customSpecifications ? { customSpecifications } : {}),
            },
          });

      if (result.error) {
        throw result.error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
      void queryClient.invalidateQueries({ queryKey: usedCategoryKeys(tenantKey) });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'kpi-products'] });
      onClose();
    },
    onError: (error) => {
      triggerHaptic('error');
      // §2.9 — `sku_taken` is a field message, not a toast: the merchant typed the key
      // and needs to see which field it belongs to.
      if (extractProblemCode(error) === 'sku_taken') {
        setServerError(null);
        setError('sku', { type: 'server', message: 'sku_taken' });
        return;
      }
      setServerError(problemMessage(error, t));
    },
  });

  const categoryError = errors.globalCategoryId ? t('taxonomy.required') : null;

  return (
    <Panel
      title={editing ? t('merchant.catalog.editProduct') : t('merchant.catalog.newProduct')}
      submitLabel={t('common.save')}
      busy={mutation.isPending}
      error={serverError}
      onClose={onClose}
      onSubmit={(event) =>
        void handleSubmit((values) => {
          if (customSpecs.length > 0 && !customSpecsValid(customSpecs)) {
            setCustomSpecsAttempted(true);
            return;
          }
          mutation.mutate(values);
        })(event)
      }
    >
      {/* §7.1 — the Global Category Picker is field 1 and required. The server payload
          carries the authoritative leaf id and path; no client-side derivation. */}
      <Suspense fallback={<p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p>}>
        <LazyTaxonomyPicker
          value={watch('globalCategoryId') || null}
          displayPath={displayPath}
          onChange={(selection) => {
            if (selection) pickLeaf(selection);
          }}
        />
      </Suspense>
      {categoryError ? (
        <p role="alert" id="product-category-error" className="text-caption text-destructive">
          {categoryError}
        </p>
      ) : null}
      {!isOtherProducts ? (
        <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => void switchToOtherProducts()}>
          {t('merchant.products.switchToOtherProducts')}
        </Button>
      ) : null}

      {/* `#product-name` is the create/edit audit marker — the label is bound to it. */}
      <Field
        id="product-name"
        label={t('merchant.catalog.nameFaLabel')}
        error={errors.name ? t('merchant.catalog.validationName') : null}
      >
        <Input
          id="product-name"
          required
          aria-invalid={Boolean(errors.name)}
          aria-describedby={errors.name ? 'product-name-error' : undefined}
          {...register('name')}
        />
      </Field>

      {/* §2.9 — optional inventory key, capped at 64 characters and trimmed on submit.
          A duplicate comes back as `sku_taken` and lands inline on this field. */}
      <Field
        id="prod-sku"
        label={t('merchant.catalog.skuLabel')}
        hint={t('merchant.catalog.skuHint')}
        error={errors.sku ? t('merchant.catalog.skuTaken') : null}
      >
        <Input
          id="prod-sku"
          dir="ltr"
          maxLength={SKU_MAX_LENGTH}
          autoComplete="off"
          placeholder={t('merchant.products.skuPlaceholder')}
          aria-invalid={Boolean(errors.sku)}
          aria-describedby={errors.sku ? 'prod-sku-error' : 'prod-sku-hint'}
          {...register('sku', {
            onChange: () => {
              // A server-mapped duplicate belongs to the value that was rejected.
              if (errors.sku) {
                clearErrors('sku');
              }
            },
          })}
        />
      </Field>

      <div className={cn('grid gap-3', !editing && 'grid-cols-2')}>
        <Field
          id="prod-price"
          label={`${t('merchant.catalog.salePriceLabel')} (${currencyUnit})`}
          hint={hasVariants ? t('variants.baseManagedHint') : undefined}
          // The sale/original invariant — client (`custom`) or server (`server`,
          // `invalid_compare_at_price`) — reports the same exact locale sentence.
          error={
            errors.price
              ? t('merchant.catalog.validationPrice')
              : null
          }
        >
          <MoneyInput
            id="prod-price"
            currency={currency}
            disabled={hasVariants}
            value={watch('price')}
            onChange={(raw) => setValue('price', raw, { shouldDirty: true })}
            aria-invalid={Boolean(errors.price)}
            aria-describedby={errors.price ? 'prod-price-error' : 'prod-price-hint'}
          />
        </Field>

        {!editing ? (
          <Field
            id="prod-stock"
            label={t('merchant.catalog.stockLabel')}
            error={errors.stock ? t('merchant.catalog.validationStock') : null}
          >
            <Input
              id="prod-stock"
              dir="ltr"
              inputMode="numeric"
              aria-invalid={Boolean(errors.stock)}
              aria-describedby={errors.stock ? 'prod-stock-error' : undefined}
              {...register('stock')}
            />
          </Field>
        ) : null}
      </div>

      <Field
        id="prod-cost-price"
        label={`${t('merchant.catalog.costPriceLabel')} (${currencyUnit})`}
        error={errors.costPrice ? t('merchant.catalog.validationPrice') : null}
        hint={t('merchant.catalog.costPriceHint')}
      >
        <MoneyInput
          id="prod-cost-price"
          currency={currency}
          value={watch('costPrice')}
          onChange={(raw) => setValue('costPrice', raw, { shouldDirty: true })}
          aria-invalid={Boolean(errors.costPrice)}
          aria-describedby={errors.costPrice ? 'prod-cost-price-error' : 'prod-cost-price-hint'}
        />
      </Field>

      {/* §5.4 bug 3 — the boolean switch mirrors the `VisibilityRow` RTL wrapper exactly:
          one accessible label, control at the row start in both directions. */}
      <Suspense fallback={<p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p>}>
        {selectedSlug ? (
          <LazyTaxonomyAttributes
            key={structuredEpoch}
            leafSlug={selectedSlug}
            values={structuredValues}
            variantAxisCodes={variantAxisCodes}
            onChange={(next) => {
              setTaxonomyTouched(true);
              setStructuredValues(next);
            }}
          />
        ) : null}
      </Suspense>

      {/* §5.3 — the custom-specs editor exists only on an allowCustomAttributes leaf
          (other-products), and a product with zero rows renders no section. */}
      {allowCustomAttributes ? (
        <Suspense fallback={<p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p>}>
          <LazyProductCustomSpecs
            rows={customSpecs}
            onChange={(rows) => {
              setCustomSpecs(rows);
              setCustomSpecsTouched(true);
            }}
          />
          {customSpecsAttempted ? (
            <p role="status" className="text-caption text-destructive-soft-foreground">
              {t('merchant.catalog.specValidationEmpty')}
            </p>
          ) : null}
        </Suspense>
      ) : null}

      {editing ? (
        <p className="text-caption text-muted-foreground">{t('merchant.catalog.editStockHint')}</p>
      ) : null}

      <Disclosure label={t('merchant.catalog.advancedToggle')}>
        <Field id="prod-name-en" label={t('merchant.catalog.nameEnLabel')}>
          <Input id="prod-name-en" dir="ltr" autoComplete="off" {...register('nameEn')} />
        </Field>

        <Field id="prod-desc" label={t('merchant.catalog.descriptionLabel')}>
          <Textarea id="prod-desc" maxLength={4000} {...register('description')} />
        </Field>
      </Disclosure>

      <VisibilityRow
        id="prod-active"
        label={t('merchant.catalog.visibilityLabel')}
        checked={watch('isActive')}
        onChange={(next) => setValue('isActive', next)}
      />

      {/* v0.7.0 A.1 — collapsed «گزینهها و تنوع» section (§3.5): the editor is its own
          lazy chunk, so a merchant with simple products never downloads it. */}
      {editing ? (
        <VariantsSection tenantKey={tenantKey} currency={currency} productId={editing.id} />
      ) : null}

      {/* v0.6.0 F2a — digital delivery is configured per *saved* product (the routes
          are keyed by `productId`), so the section only exists while editing.
          v0.7.0 §2.8 — a product with variants cannot also carry a digital code, so the
          section is replaced by the same rule the server enforces (`digital_product_
          variant_not_allowed`). */}
      {editing && hasVariants ? (
        <p className="rounded-lg border border-border bg-muted p-3 text-caption text-muted-foreground">
          {t('variants.digitalManagedHint')}
        </p>
      ) : editing ? (
        <DigitalDeliverySection tenantKey={tenantKey} productId={editing.id} />
      ) : null}
    </Panel>
  );
}
/**
 * v0.7.0 A.1 — the collapsed «گزینهها و تنوع» section. The editor chunk is requested
 * only when the merchant opens it, which is what keeps `ENTRY_MAX` untouched.
 */
const LazyTaxonomyPicker = lazy(async () => {
  const module = await import('./TaxonomyFields');
  return { default: module.TaxonomyPicker };
});
const LazyTaxonomyAttributes = lazy(async () => {
  const module = await import('./TaxonomyFields');
  return { default: module.TaxonomyAttributes };
});
const LazyProductCustomSpecs = lazy(async () => {
  const module = await import('./ProductCustomSpecs');
  return { default: module.ProductCustomSpecs };
});
const LazyVariantsPanel = lazy(() => import('./MerchantProductVariantsPanel'));

function VariantsSection({
  tenantKey,
  currency,
  productId,
}: {
  tenantKey: string;
  currency: string;
  productId: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <section className="rounded-lg border border-border bg-card p-3">
      <h3 className="text-section-title text-foreground">{t('variants.sectionTitle')}</h3>
      <p className="mt-1 text-caption text-muted-foreground">
        {t('variants.sectionDescription')}
      </p>
      <Button
        type="button"
        variant="outline"
        className="mt-2 min-h-11 w-full"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {t('variants.manage')}
      </Button>
      {open ? (
        <Suspense
          fallback={
            <div className="mt-2">
              <LoadingState rows={3} />
            </div>
          }
        >
          <LazyVariantsPanel
            tenantKey={tenantKey}
            currency={currency}
            productId={productId}
            open
            onClose={() => setOpen(false)}
          />
        </Suspense>
      ) : null}
    </section>
  );
}

const stockSchema = z.object({
  delta: z
    .string()
    .trim()
    .refine((v) => {
      const normalized = toLatinDigits(v);
      const parsed = Number.parseInt(normalized, 10);
      return /^\d+$/.test(normalized) && Number.isSafeInteger(parsed) && parsed > 0;
    }),
  reason: z.string().trim().max(500),
});

type StockFormValues = z.infer<typeof stockSchema>;

/** §2.5 — the only amount presets; the direction toggle decides the sign. */
const STOCK_PRESETS = [1, 5, 10, 50, 100] as const;

function StockPanel({
  tenantKey,
  product,
  onHistory,
  onClose,
}: {
  tenantKey: string;
  product: ProductDto;
  onHistory?: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);
  const [stockMode, setStockMode] = useState<'increase' | 'decrease'>('increase');
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    setValue,
    watch,
    handleSubmit,
    formState: { errors },
  } = useForm<StockFormValues>({
    resolver: zodResolver(stockSchema),
    defaultValues: { delta: '1', reason: '' },
  });

  // §2.5 — direction is owned by the toggle only. A preset is a plain amount: with
  // «کاهش» selected, `50` means −۵۰ and the preview follows the same sign.
  const deltaAmount = Math.max(
    0,
    Number.parseInt(toLatinDigits(watch('delta') || ''), 10) || 0,
  );
  const currentStock = toNumber(product.stock);
  const newStock = Math.max(
    0,
    currentStock + (stockMode === 'increase' ? deltaAmount : -deltaAmount),
  );

  const mutation = useMutation({
    mutationFn: async (values: StockFormValues) => {
      const { error } = await apiClient.POST('/api/v1/merchant/products/{id}/stock-adjust', {
        params: { path: { id: product.id } },
        body: {
          delta: Number.parseInt(toLatinDigits(values.delta), 10) * (stockMode === 'increase' ? 1 : -1),
          reason: values.reason || null,
        },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
      onClose();
    },
    onError: (error) => {
      triggerHaptic('error');
      setServerError(problemMessage(error, t));
    },
  });

  return (
    <Panel
      title={t('merchant.catalog.stockAdjustTitle')}
      description={`${product.name} — ${t('merchant.catalog.currentStock', {
        count: formatNumber(toNumber(product.stock), lang),
      })}`}
      submitLabel={t('merchant.catalog.applyStock')}
      busy={mutation.isPending}
      error={serverError}
      onClose={onClose}
      onSubmit={(event) => void handleSubmit((values) => mutation.mutate(values))(event)}
    >
      {onHistory ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 w-full justify-start"
          onClick={onHistory}
        >
          <HistoryIcon className="size-4 shrink-0" />
          <span className="truncate">{t('merchant.catalog.stockHistoryAction')}</span>
        </Button>
      ) : null}

      <div className="flex flex-wrap gap-2" role="group" aria-label={t('merchant.catalog.stockDirection')}>
        <Button type="button" variant={stockMode === 'increase' ? 'default' : 'outline'} aria-pressed={stockMode === 'increase'} onClick={() => setStockMode('increase')}>{t('merchant.catalog.increaseStock')}</Button>
        <Button type="button" variant={stockMode === 'decrease' ? 'default' : 'outline'} aria-pressed={stockMode === 'decrease'} onClick={() => setStockMode('decrease')}>{t('merchant.catalog.decreaseStock')}</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {STOCK_PRESETS.map((preset) => (
          <Button
            key={preset}
            type="button"
            variant={deltaAmount === preset ? 'default' : 'outline'}
            size="sm"
            aria-pressed={deltaAmount === preset}
            className="min-w-11 tabular-nums"
            onClick={() => {
              triggerHaptic('selection');
              setValue('delta', String(preset), { shouldValidate: true });
            }}
          >
            {formatNumber(preset, lang, { useGrouping: false })}
          </Button>
        ))}
      </div>

      <p aria-live="polite" className="text-caption tabular-nums text-foreground">
        {t('merchant.catalog.stockNewValuePreview', {
          count: formatNumber(newStock, lang),
        })}
      </p>

      <Field
        id="stock-delta"
        label={t('merchant.catalog.deltaLabel')}
        error={errors.delta ? t('merchant.catalog.validationDelta') : null}
      >
        <Input
          id="stock-delta"
          dir="ltr"
          inputMode="numeric"
          aria-invalid={Boolean(errors.delta)}
          aria-describedby={errors.delta ? 'stock-delta-error' : undefined}
          {...register('delta')}
        />
      </Field>

      <Field id="stock-reason" label={t('merchant.catalog.deltaReasonLabel')}>
        <Input
          id="stock-reason"
          maxLength={500}
          placeholder={t('merchant.catalog.stockReasonPlaceholder')}
          {...register('reason')}
        />
      </Field>
    </Panel>
  );
}

function ImagesPanel({
  tenantKey,
  product,
  onClose,
}: {
  tenantKey: string;
  product: ProductDto;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [queue, setQueue] = useState<QueuedImage[]>([]);
  const [altText, setAltText] = useState('');
  const [altTarget, setAltTarget] = useState<ProductImageDto | null>(null);
  const [altDraft, setAltDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [summary, setSummary] = useState<{ uploaded: number; total: number } | null>(null);
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const previewsRef = useRef(new Map<string, string>());
  const uploading = progress !== null;

  const imagesQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'product-images', product.id],
    queryFn: async () => {
      const { data, error: problem } = await apiClient.GET(
        '/api/v1/merchant/products/{productId}/images',
        { params: { path: { productId: product.id } } },
      );
      if (problem || !data) {
        throw new Error('Failed to load images');
      }
      return data;
    },
  });

  const refresh = () => {
    void queryClient.invalidateQueries({
      queryKey: ['merchant', tenantKey, 'product-images', product.id],
    });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
  };

  // One object URL per queued file; revoked when the file leaves the queue and on unmount.
  useEffect(() => {
    const previews = previewsRef.current;
    return () => {
      previews.forEach((url) => revokePreviewUrl(url));
      previews.clear();
    };
  }, []);

  const dropQueued = (id: string) => {
    const url = previewsRef.current.get(id);
    if (url) {
      revokePreviewUrl(url);
      previewsRef.current.delete(id);
    }
    setQueue((current) => current.filter((item) => item.id !== id));
  };

  /**
   * Appends a new selection to the queue: dedupe by name+size+lastModified, validate
   * every file with the existing type/size limits, and stop at ten. Invalid files are
   * reported through the panel's error slot; the valid ones still queue.
   */
  const handleFiles = (files: File[]) => {
    setError(null);
    setSummary(null);
    if (files.length === 0) {
      return;
    }

    const seen = new Set(queue.map((item) => queuedImageKey(item.file)));
    const accepted: File[] = [];
    let nextError: string | null = null;

    for (const file of files) {
      const key = queuedImageKey(file);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      if (!isSupportedImageFile(file)) {
        nextError ??= t('merchant.catalog.invalidFileType');
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        nextError ??= t('merchant.catalog.fileTooLarge');
        continue;
      }
      if (queue.length + accepted.length >= MAX_QUEUED_IMAGES) {
        nextError = t('merchant.catalog.queueLimit', { count: MAX_QUEUED_IMAGES });
        break;
      }
      accepted.push(file);
    }

    if (accepted.length === 0 && !nextError) {
      nextError = t('merchant.catalog.queueLimit', { count: MAX_QUEUED_IMAGES });
    }
    if (nextError) {
      setError(nextError);
    }
    if (accepted.length === 0) {
      return;
    }

    const appended = accepted.map((file) => {
      const id = `queued-${(queueSequence += 1)}`;
      const previewUrl = createPreviewUrl(file);
      previewsRef.current.set(id, previewUrl);
      return { id, file, previewUrl };
    });
    setQueue((current) => [...current, ...appended]);
  };

  const runQueue = async () => {
    if (uploading || queue.length === 0) {
      return;
    }

    const batch = [...queue];
    const failed: string[] = [];
    let uploaded = 0;
    setError(null);
    setSummary(null);
    setFailedIds([]);

    for (let index = 0; index < batch.length; index += 1) {
      const item = batch[index];
      if (!item) {
        continue;
      }
      setProgress({ current: index + 1, total: batch.length });
      try {
        const result = await uploadProductImage(product.id, item.file, altText);
        if (result.error || !result.data) {
          throw result.error ?? new Error('Upload failed');
        }
        uploaded += 1;
        dropQueued(item.id);
      } catch (problem) {
        failed.push(item.id);
        setError(problemMessage(problem, t));
      }
    }

    setProgress(null);
    setFailedIds(failed);
    setSummary({ uploaded, total: batch.length });
    triggerHaptic(uploaded > 0 ? 'success' : 'error');
    refresh();
  };

  const primaryMutation = useMutation({
    mutationFn: async (imageId: string) => {
      const { error: problem } = await apiClient.POST(
        '/api/v1/merchant/products/{productId}/images/{imageId}/primary',
        { params: { path: { productId: product.id, imageId } } },
      );
      if (problem) {
        throw problem;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      refresh();
    },
    onError: (problem) => setError(problemMessage(problem, t)),
  });

  const deleteMutation = useMutation({
    mutationFn: async (imageId: string) => {
      const { error: problem } = await apiClient.DELETE(
        '/api/v1/merchant/products/{productId}/images/{imageId}',
        { params: { path: { productId: product.id, imageId } } },
      );
      if (problem) {
        throw problem;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      if (altTarget) {
        setAltTarget(null);
      }
      refresh();
    },
    onError: (problem) => setError(problemMessage(problem, t)),
  });

  const altMutation = useMutation({
    mutationFn: async (image: ProductImageDto) => {
      const { error: problem } = await apiClient.PATCH(
        '/api/v1/merchant/products/{productId}/images/{imageId}',
        {
          params: { path: { productId: product.id, imageId: image.id } },
          body: { altText: altDraft.trim() || null, sortOrder: image.sortOrder },
        },
      );
      if (problem) {
        throw problem;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      setAltTarget(null);
      refresh();
    },
    onError: (problem) => {
      triggerHaptic('error');
      setError(problemMessage(problem, t));
    },
  });

  return (
    <Panel
      title={t('merchant.catalog.imagesTitle')}
      description={product.name}
      error={error}
      onClose={onClose}
    >
      {altTarget ? (
        <div className="space-y-2 rounded-control border border-border bg-background p-3">
          <Field id="image-alt-edit" label={t('merchant.catalog.altTextLabel')}>
            <Input
              id="image-alt-edit"
              maxLength={300}
              value={altDraft}
              onChange={(event) => setAltDraft(event.target.value)}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setAltTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={altMutation.isPending}
              onClick={() => altMutation.mutate(altTarget)}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2 rounded-control border border-border bg-background p-3">
          <Field id="image-file" label={t('merchant.catalog.uploadImageLabel')}>
            {/* The native control stays the real picker (sr-only but focusable and
                label-linked); the dashed zone is its `<label>` surface, so a click
                anywhere in the box — or Enter/Space on the focused input — opens
                the device picker. `handleFiles` keeps ownership of validation and
                appends to the queue; nothing uploads until the button is pressed. */}
            <label
              htmlFor="image-file"
              className="flex min-h-24 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-control border border-dashed border-border bg-card px-3 py-3 text-center transition-colors duration-150 hover:bg-muted active:scale-[0.98] focus-within:ring-2 focus-within:ring-ring motion-reduce:transition-none"
            >
              <Upload
                className="size-5 text-muted-foreground"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="text-label font-medium text-foreground">
                {t('merchant.catalog.chooseImageCta')}
              </span>
              <span className="text-caption text-muted-foreground">
                {t('merchant.catalog.imagePickerHint')}
              </span>
              <input
                id="image-file"
                type="file"
                multiple
                accept={IMAGE_TYPES.join(',')}
                onChange={(event) => {
                  const selected = Array.from(event.target.files ?? []);
                  handleFiles(selected);
                }}
                onClick={(event) => {
                  // Reset on open, never in `onChange`: clearing the value while
                  // `handleFiles` still reads the Files invalidates the Android
                  // WebView content URI and the upload never leaves the device.
                  event.currentTarget.value = '';
                }}
                className="sr-only"
              />
            </label>
          </Field>

          <Field id="image-alt" label={t('merchant.catalog.altTextLabel')}>
            <Input
              id="image-alt"
              maxLength={300}
              value={altText}
              onChange={(event) => setAltText(event.target.value)}
            />
          </Field>

          {queue.length > 0 ? (
            <ul className="grid grid-cols-3 gap-2" data-testid="image-queue">
              {queue.map((item) => {
                const failed = failedIds.includes(item.id);
                return (
                  <li
                    key={item.id}
                    className="overflow-hidden rounded-control border border-border bg-card"
                  >
                    <div className="aspect-square bg-muted">
                      {item.previewUrl ? (
                        <img src={item.previewUrl} alt="" className="size-full object-cover" />
                      ) : (
                        <div className="flex size-full items-center justify-center text-muted-foreground">
                          <ImagePlus className="size-5" strokeWidth={1.75} aria-hidden="true" />
                        </div>
                      )}
                    </div>

                    <bdi
                      dir="ltr"
                      className="block w-full truncate px-2 pt-1 text-start text-caption text-muted-foreground [unicode-bidi:isolate]"
                    >
                      {item.file.name}
                    </bdi>

                    {failed ? (
                      <p className="px-2 text-caption text-destructive-soft-foreground">
                        {t('merchant.catalog.uploadFailed')}
                      </p>
                    ) : null}

                    <div className="flex justify-end p-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="shrink-0"
                        disabled={uploading}
                        aria-label={t('merchant.catalog.removeQueued', {
                          name: item.file.name,
                        })}
                        onClick={() => dropQueued(item.id)}
                      >
                        <X className="size-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}

          <Button
            type="button"
            size="sm"
            className="w-full disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
            disabled={queue.length === 0 || uploading}
            onClick={() => void runQueue()}
          >
            <Upload className="size-4" aria-hidden="true" />
            <span>
              {progress
                ? t('merchant.catalog.uploadProgress', {
                    current: progress.current,
                    total: progress.total,
                  })
                : t('merchant.catalog.uploadCta')}
            </span>
          </Button>

          {summary ? (
            <p role="status" aria-live="polite" className="text-caption text-muted-foreground">
              {t('merchant.catalog.uploadSummary', {
                uploaded: summary.uploaded,
                total: summary.total,
              })}
            </p>
          ) : null}
        </div>
      )}

      {imagesQuery.isLoading ? (
        <LoadingState rows={2} />
      ) : !imagesQuery.data || imagesQuery.data.length === 0 ? (
        <EmptyState embedded description={t('merchant.catalog.emptyImages')} />
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {imagesQuery.data.map((image) => (
            <div
              key={image.id}
              className="overflow-hidden rounded-control border border-border bg-card"
            >
              <div className="aspect-square bg-muted">
                <img
                  src={image.url}
                  alt={image.altText ?? product.name}
                  loading="lazy"
                  className="size-full object-cover"
                />
              </div>

              <button
                type="button"
                onClick={() => {
                  setAltTarget(image);
                  setAltDraft(image.altText ?? '');
                }}
                aria-label={`${t('merchant.catalog.altTextLabel')}: ${image.altText ?? product.name}`}
                className="flex min-h-11 w-full cursor-pointer items-center gap-1 px-2 text-start text-caption text-muted-foreground"
              >
                <Pencil className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{image.altText ?? t('merchant.catalog.altTextLabel')}</span>
              </button>

              <div className="flex flex-wrap items-center justify-between gap-1 px-2 pb-2">
                {image.isPrimary ? (
                  <Badge variant="success">
                    <Star className="size-3" aria-hidden="true" />
                    <span className="sr-only">{t('merchant.catalog.primaryBadge')}</span>
                  </Badge>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={t('merchant.catalog.setPrimary')}
                    disabled={primaryMutation.isPending}
                    onClick={() => primaryMutation.mutate(image.id)}
                    className="shrink-0"
                  >
                    <Star className="size-4" aria-hidden="true" />
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('common.delete')}
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate(image.id)}
                  className="shrink-0 text-destructive-soft-foreground"
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
