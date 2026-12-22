import { zodResolver } from '@hookform/resolvers/zod';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Boxes,
  Check,
  ChevronDown,
  Copy,
  FolderOpen,
  GripVertical,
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
import {
  buildCategoryTree,
  categorySubtreeIds,
  flattenCategories,
  type CategoryTreeNode,
} from '@/shared/lib/category-tree';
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
import {
  copyTextToClipboard,
  triggerHaptic,
} from '@/shared/lib/telegram';
import { moveRow, useRowReorder } from '@/shared/lib/use-row-reorder';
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
import { Select } from '@/shared/ui/select';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import { Switch } from '@/shared/ui/switch';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';
import { createCategoryWithGeneratedSlug } from './category-slug';
import { ProductShareDialog } from './ProductShareDialog';
import { ProductQrDialog } from './ProductQrDialog';
import { HistoryIcon, StockHistorySheet } from './StockHistorySheet';
// v0.7.0 — the «گزینهها و تنوع» section shell renders its own labels before the lazy
// panel chunk is requested, so the variants copy rides this (already lazy) route chunk.
import '@/shared/lib/i18n-v070-variants';
import { StickyFormFooter } from '@/shared/ui/sticky-form-footer';

type CategoryDto = components['schemas']['CategoryDto'];
type CategoryDefinitionDto = { key: string; type: 'text' | 'choice'; options: string[] };
type ProductDto = components['schemas']['ProductDto'];
type ProductImageDto = components['schemas']['ProductImageDto'];
type ProductSpecificationDto = components['schemas']['ProductSpecificationDto'];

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
  categoryId: string | undefined;
  onSaleOnly: boolean;
  lowStockOnly: boolean;
}

const EMPTY_PRODUCT_FILTERS: ProductFilterDraft = {
  status: 'all',
  categoryId: undefined,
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

/** The `، `-joined display of a choice row (ADR-0009 §2.3) — one separator everywhere. */
const SPEC_CHOICE_JOIN = '، ';

/** `رنگ` / ` colour ` / `COLOR` are the same definition key. Old string-array
 *  templates may hand us a bare string or `undefined`, so never throw on input. */
function normalizeSpecKey(key: string | null | undefined): string {
  return typeof key === 'string' ? key.trim().toLocaleLowerCase() : '';
}

/** A display string back into its selections (legacy rows carry only `value`). */
function splitSpecChoices(value: string): string[] {
  return value
    .split(/[،,]/)
    .map((part) => part.trim())
    .filter(Boolean);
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

/** Catalog copy for a `{ code }` problem; anything unmapped keeps the localized default. */
function problemText(error: unknown, copy: Record<string, string>, fallback: string): string {
  const code = extractProblemCode(error);
  const known = code ? copy[code] : undefined;
  // D-C5-8: the fallback is the caller's localized `app.errorGeneric`, never the
  // raw server detail/title that `extractProblemMessage` would return.
  return known ?? fallback;
}

function categoryLabel(category: CategoryDto, lang: string): string {
  return lang === 'en' && category.nameEn ? category.nameEn : category.name;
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
 * §1.5/§2.3 — the categories tab as a tree. A parent that has children renders its
 * descendants in an indented group with a start-side guide rail (`border-s-2` +
 * `ps-4 ms-2`, both logical, so the rail sits on the RTL start edge and mirrors in
 * LTR). The parent row carries the child counter and an expand/collapse control
 * (`aria-expanded` + a named label); expansion is the default, so the first paint
 * shows the whole tree. The API stays flat and `buildCategoryTree` promotes an
 * orphan (its parent is not in the loaded page) to a root instead of hiding it.
 * Every row keeps its badge, edit and delete affordances; the row action buttons
 * never bubble into the body button that opens the category's products.
 */
function CategoryTreeList({
  nodes,
  busy,
  indent,
  canManage,
  onEdit,
  onDelete,
  onOpen,
}: {
  nodes: CategoryTreeNode<CategoryDto>[];
  busy: boolean;
  indent?: boolean;
  /** `products.manage` — category create/edit/delete ride on the products code. */
  canManage: boolean;
  onEdit: (category: CategoryDto) => void;
  onDelete: (category: CategoryDto) => void;
  onOpen: (category: CategoryDto) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (id: string) => {
    triggerHaptic('selection');
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  return (
    <ul className={cn('space-y-2.5', indent && 'ms-2 border-s-2 border-border ps-4')}>
      {nodes.map((node) => {
        const category = node.category;
        const childCount = node.children.length;
        const isCollapsed = collapsed.has(category.id);
        return (
          <li key={category.id} className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 rounded-control border border-border bg-card p-3">
              <div className="flex min-w-0 flex-1 items-center gap-1">
                {childCount > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="shrink-0"
                    aria-expanded={!isCollapsed}
                    aria-label={
                      isCollapsed
                        ? t('merchant.catalog.categoryExpand', { name: category.name })
                        : t('merchant.catalog.categoryCollapse', { name: category.name })
                    }
                    onClick={() => toggle(category.id)}
                  >
                    <ChevronDown
                      className={cn('size-4 transition-transform', !isCollapsed && 'rotate-180')}
                      aria-hidden="true"
                    />
                  </Button>
                ) : null}
                <button
                  type="button"
                  className="min-h-11 min-w-0 flex-1 text-start"
                  aria-haspopup="dialog"
                  aria-label={t('merchant.catalog.viewCategoryProducts', { name: category.name })}
                  onClick={() => onOpen(category)}
                >
                  <span className="block truncate text-card-title text-foreground">{category.name}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1">
                    {childCount > 0 ? (
                      <Badge variant="secondary">
                        {t('merchant.catalog.categoryChildrenCount', {
                          count: formatNumber(childCount, lang),
                        })}
                      </Badge>
                    ) : null}
                    {indent ? <Badge variant="secondary">{t('merchant.catalog.subcategory')}</Badge> : null}
                  </span>
                  {category.nameEn ? <span dir="ltr" className="block truncate text-caption text-muted-foreground">{category.nameEn}</span> : null}
                </button>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Badge variant={category.isActive ? 'default' : 'secondary'}>
                  {category.isActive ? t('common.active') : t('common.inactive')}
                </Badge>
                {canManage ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={t('common.edit')}
                      onClick={() => onEdit(category)}
                    >
                      <Pencil className="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('common.delete')}
                      disabled={busy}
                      onClick={() => onDelete(category)}
                      className="text-destructive-soft-foreground"
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
            {childCount > 0 && !isCollapsed ? (
              <CategoryTreeList
                nodes={node.children}
                busy={busy}
                indent
                canManage={canManage}
                onEdit={onEdit}
                onDelete={onDelete}
                onOpen={onOpen}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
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

  const [tab, setTab] = useState<'products' | 'categories'>('products');
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string | undefined>(undefined);
  const [statusFilter, setStatusFilter] = useState<ProductStatusFilter>('all');
  const [sortBy, setSortBy] = useState<ProductSort>('newest');
  const [onSaleOnly, setOnSaleOnly] = useState(false);
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [page, setPage] = useState(1);
  /** `null` = the sheet is closed; otherwise the four axes being edited, uncommitted. */
  const [filterDraft, setFilterDraft] = useState<ProductFilterDraft | null>(null);

  const [productSheet, setProductSheet] = useState<{ editing: ProductDto | null } | null>(null);
  const [categorySheet, setCategorySheet] = useState<{ editing: CategoryDto | null } | null>(null);
  const [categoryProducts, setCategoryProducts] = useState<CategoryDto | null>(null);
  // The shop can hold more than one page per category (the API caps pageSize at 100), so the
  // sheet pages instead of silently truncating: `hasNextPage` walks `total` from the response.
  const categoryProductsQuery = useInfiniteQuery({
    queryKey: ['merchant', tenantKey, 'products', 'category-sheet', categoryProducts?.id ?? 'none'],
    enabled: categoryProducts !== null,
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products', {
        params: { query: { page: pageParam, pageSize: 100, categoryId: categoryProducts?.id } },
      });
      if (error || !data) throw new Error('Failed to load products');
      return data;
    },
    getNextPageParam: (lastPage) => {
      const page = Number(lastPage.page ?? 1);
      const pageSize = Number(lastPage.pageSize ?? 100);
      return page * pageSize < Number(lastPage.total ?? 0) ? page + 1 : undefined;
    },
  });
  const categorySheetProducts = categoryProductsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const [stockProduct, setStockProduct] = useState<ProductDto | null>(null);
  const [imagesProduct, setImagesProduct] = useState<ProductDto | null>(null);
  /** W6-7 — the row whose «⋯» sheet is open (manage images / copy link / delete). */
  const [menuProduct, setMenuProduct] = useState<ProductDto | null>(null);
  /** b7 §2.5 — the product whose stock-movement sheet is open. */
  const [historyProduct, setHistoryProduct] = useState<ProductDto | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    { kind: 'product' | 'category'; id: string; name: string } | null
  >(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  /** W5.2 — the row whose prepared channel post is open. */
  const [channelPostProduct, setChannelPostProduct] = useState<ProductDto | null>(null);
  const [qrProduct, setQrProduct] = useState<ProductDto | null>(null);
  /** W4 — the row whose «حذف تخفیف» request is in flight. */
  const [clearingDiscountId, setClearingDiscountId] = useState<string | null>(null);

  /** The shop slug addresses the public QR PNG and the copy-link URL. */
  const shopSlug = shop?.slug ?? '';

  const categoriesQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'categories'],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/categories', {
        params: { query: { page: 1, pageSize: 100 } },
      });
      if (error || !data) {
        throw new Error('Failed to load categories');
      }
      // The page's `total` is kept: the tree is built from page 1 (`pageSize: 100`) and a
      // merchant with more categories than one page must be told the tree is partial.
      return data;
    },
  });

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
            categoryId: categoryFilter,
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
    categoryId: categoryFilter,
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
    setCategoryFilter(next.categoryId);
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

  const categories = categoriesQuery.data?.items ?? [];
  /** §1.5 — the tree is built from page 1 (`pageSize: 100`); more rows than that is partial. */
  const categoriesTruncated =
    toNumber(categoriesQuery.data?.total, categories.length) > categories.length;
  const categoryName = (id: string) => {
    const found = categories.find((item) => item.id === id);
    return found ? categoryLabel(found, lang) : null;
  };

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
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'kpi-products'] });
    },
    onError: (error) => {
      triggerHaptic('error');
      setPendingDelete(null);
      setBanner(
        problemText(
          error,
          { product_in_use: t('merchant.catalog.deleteProductInUse') },
          t('app.errorGeneric'),
        ),
      );
    },
  });

  const deleteCategoryMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/categories/{id}', {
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
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'categories'] });
    },
    onError: (error) => {
      triggerHaptic('error');
      setPendingDelete(null);
      setBanner(
        problemText(
          error,
          {
            // §1.5 — children win over products on the server, so the two codes keep
            // two distinct messages: «first move the children» is not «it has products».
            category_has_children: t('merchant.catalog.deleteCategoryHasChildren'),
            category_in_use: t('merchant.catalog.deleteCategoryInUse'),
          },
          t('app.errorGeneric'),
        ),
      );
    },
  });

  const openProductSheet = (editing: ProductDto | null) => {
    setBanner(null);
    if (!editing && categories.length === 0) {
      setBanner(t('merchant.catalog.needCategoryFirst'));
      setTab('categories');
      return;
    }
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
        body: { categoryId: null, productIds: [product.id], mode: 'clear', value: null },
      });
      if (error) {
        throw error;
      }
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
    } catch (error) {
      triggerHaptic('error');
      setBanner(problemText(error, {}, t('app.errorGeneric')));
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
            <>
              {tab === 'products' ? (
                <Button type="button" size="sm" onClick={() => openProductSheet(null)}>
                  <Plus className="size-4" aria-hidden="true" />
                  <span>{t('merchant.catalog.newProduct')}</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setBanner(null);
                    setCategorySheet({ editing: null });
                  }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  <span>{t('merchant.catalog.newCategory')}</span>
                </Button>
              )}
            </>
          ) : null}
        </div>
      </div>

      <div
        role="group"
        aria-label={t('merchant.catalog.title')}
        className="grid grid-cols-2 gap-1 rounded-control border border-border bg-card p-1"
      >
        {(
          [
            ['products', t('merchant.catalog.tabProducts'), productsQuery.data?.total],
            ['categories', t('merchant.catalog.tabCategories'), categories.length],
          ] as const
        ).map(([value, label, count]) => (
          <button
            key={value}
            type="button"
            aria-pressed={tab === value}
            onClick={() => {
              triggerHaptic('selection');
              setTab(value);
              setBanner(null);
            }}
            className={cn(
              'min-h-11 cursor-pointer rounded-badge px-3 text-caption font-semibold transition-colors',
              tab === value
                ? 'bg-primary-soft text-primary-soft-foreground'
                : 'text-muted-foreground',
            )}
          >
            <span>{label}</span>{' '}
            <span className="tabular-nums">({formatNumber(count, lang)})</span>
          </button>
        ))}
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

      {tab === 'products' ? (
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
                              <bdi>{categoryName(product.categoryId) ?? '—'}</bdi>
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

                {categories.length > 0 ? (
                  <div className="space-y-2">
                    <h3 className="text-label text-foreground">{t('filters.category')}</h3>
                    <FilterChips<string>
                      mode="single"
                      ariaLabel={t('filters.category')}
                      options={categories.map((category) => ({
                        value: category.id,
                        label: categoryLabel(category, lang),
                      }))}
                      selected={filterDraft.categoryId ? [filterDraft.categoryId] : []}
                      onClear={() => setFilterDraft({ ...filterDraft, categoryId: undefined })}
                      onToggle={(categoryId) => setFilterDraft({ ...filterDraft, categoryId })}
                    />
                  </div>
                ) : null}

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
      ) : (
        <div className="space-y-2.5">
          {categoriesQuery.isLoading ? (
            <LoadingState rows={3} />
          ) : categoriesQuery.isError ? (
            <ErrorState onRetry={() => void categoriesQuery.refetch()} />
          ) : categories.length === 0 ? (
            <EmptyState
              icon={<FolderOpen className="size-6" aria-hidden="true" />}
              description={t('merchant.catalog.emptyCategories')}
              action={
                canManageProducts ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setCategorySheet({ editing: null })}
                  >
                    <Plus className="size-4" aria-hidden="true" />
                    <span>{t('merchant.catalog.newCategory')}</span>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <CategoryTreeList
                nodes={buildCategoryTree(categories)}
                busy={deleteCategoryMutation.isPending}
                canManage={canManageProducts}
                onEdit={(category) => setCategorySheet({ editing: category })}
                onDelete={(category) =>
                  setPendingDelete({ kind: 'category', id: category.id, name: category.name })
                }
                onOpen={setCategoryProducts}
              />
              {/* §1.5 — a merchant with more than one page of categories is told the tree
                  is partial; the list itself stays usable (non-blocking note). */}
              {categoriesTruncated ? (
                <p className="text-caption text-muted-foreground">
                  {t('merchant.catalog.categoryTreeTruncated')}
                </p>
              ) : null}
            </>
          )}
        </div>
      )}

      {/* W8-5/W8-6 — the three product editors and the category editor are modals: the
          list above stays mounted (and unmoved) behind the scrim, and each field keeps
          its `Label`/validation/mutation wiring. Only one can be open at a time because
          every trigger lives behind the scrim of the open one. */}
      {productSheet && canManageProducts ? (
        <ProductPanel
          tenantKey={tenantKey}
          currency={currency}
          categories={categories}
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

      {/* §2.3 — the category card body opens this sheet. It lists the category's own
          products through the same `merchant products` request (`categoryId`) and reuses
          the shared `ProductActions` block, so edit / stock / images / clear-discount /
          «⋯» behave exactly as they do in the catalogue list. The sheet body keeps
          loading / error / empty states; the query key is distinct from the list's, and
          the page's product mutations invalidate the `products` prefix, which refreshes
          this query too (it lives under the same prefix). */}
      <BottomSheet
        open={categoryProducts !== null}
        onClose={() => setCategoryProducts(null)}
        title={categoryProducts?.name ?? ''}
      >
        {categoryProductsQuery.isLoading ? (
          <LoadingState rows={2} />
        ) : categoryProductsQuery.isError ? (
          <ErrorState onRetry={() => void categoryProductsQuery.refetch()} />
        ) : categorySheetProducts.length === 0 ? (
          <EmptyState
            icon={<FolderOpen className="size-6" aria-hidden="true" />}
            description={t('merchant.catalog.emptyProducts')}
          />
        ) : (
          <ul className="space-y-2.5 pb-2">
            {categorySheetProducts.map((product) => (
              <li
                key={product.id}
                className="rounded-control border border-border bg-card p-3"
              >
                <h3 className="truncate text-card-title font-semibold text-foreground">
                  {product.name}
                </h3>
                <bdi className="tabular-nums text-caption text-muted-foreground">
                  {formatMoney(product.price, currency, lang)}
                </bdi>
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
            ))}
          </ul>
        )}
        {categoryProductsQuery.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            className="mt-2 w-full"
            data-testid="category-products-load-more"
            disabled={categoryProductsQuery.isFetchingNextPage}
            onClick={() => void categoryProductsQuery.fetchNextPage()}
          >
            {t('merchant.catalog.loadMore')}
          </Button>
        ) : null}
      </BottomSheet>
      {categorySheet && canManageProducts ? (
        <CategoryPanel
          tenantKey={tenantKey}
          categories={categories}
          editing={categorySheet.editing}
          onClose={() => setCategorySheet(null)}
        />
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={
          pendingDelete?.kind === 'product'
            ? t('merchant.catalog.deleteProductTitle')
            : t('merchant.catalog.deleteCategoryTitle')
        }
        description={
          pendingDelete
            ? pendingDelete.kind === 'product'
              ? t('merchant.catalog.confirmDeleteProduct', { name: pendingDelete.name })
              : t('merchant.catalog.confirmDeleteCategory', { name: pendingDelete.name })
            : ''
        }
        confirmLabel={t('common.delete')}
        busy={deleteProductMutation.isPending || deleteCategoryMutation.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) {
            return;
          }
          if (pendingDelete.kind === 'product') {
            deleteProductMutation.mutate(pendingDelete.id);
          } else {
            deleteCategoryMutation.mutate(pendingDelete.id);
          }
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
                  setPendingDelete({
                    kind: 'product',
                    id: menuProduct.id,
                    name: menuProduct.name,
                  });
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

const categorySchema = z.object({
  name: z.string().trim().min(2).max(120),
  nameEn: z.string().trim().max(120),
  sortOrder: z
    .string()
    .trim()
    .refine((v) => v === '' || (/^\d+$/.test(toLatinDigits(v)) && Number(toLatinDigits(v)) >= 0)),
  isActive: z.boolean(),
  /** `''` = root (§1.5): the sheet sends `clearParentCategory`, never a null parent. */
  parentCategoryId: z.string(),
  specificationTemplate: z.array(z.object({ key: z.string(), type: z.enum(['text', 'choice']), options: z.array(z.string()) })),
});

type CategoryFormValues = z.infer<typeof categorySchema>;

function CategoryPanel({
  tenantKey,
  categories,
  editing,
  onClose,
}: {
  tenantKey: string;
  /** Every loaded category — the parent options are filtered from this list. */
  categories: CategoryDto[];
  editing: CategoryDto | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const [serverError, setServerError] = useState<string | null>(null);

  const initialDefinitions: CategoryDefinitionDto[] = (editing?.specificationTemplate ?? []).map((definition) => ({ key: definition.key, type: definition.type === 'choice' ? 'choice' : 'text', options: definition.options ?? [] }));
  const {
    register,
    watch,
    setValue,
    handleSubmit,
    formState: { errors },
  } = useForm<CategoryFormValues>({
    resolver: zodResolver(categorySchema),
    defaultValues: {
      name: editing?.name ?? '',
      nameEn: editing?.nameEn ?? '',
      sortOrder: String(editing ? toNumber(editing.sortOrder) : 0),
      isActive: editing ? editing.isActive : true,
      parentCategoryId: editing?.parentCategoryId ?? '',
      specificationTemplate: initialDefinitions,
    },
  });
  const [templateRows, setTemplateRows] = useState<{ id: number; definition: CategoryDefinitionDto }[]>(() =>
    initialDefinitions.map((definition, index) => ({ id: index + 1, definition })),
  );
  const templateSeq = useRef(editing?.specificationTemplate?.length ?? 0);
  const templateDefinitions = templateRows.map((row) => row.definition);
  const templateKeys = templateDefinitions.map((definition) => definition.key);
  const templateReorder = useRowReorder({ count: templateRows.length, onMove: (from, to) => { setTemplateRows((rows) => moveRow(rows, from, to)); setTemplateTouched(true); } });
  const [templateDraft, setTemplateDraft] = useState('');
  const [templateTypeDraft, setTemplateTypeDraft] = useState<'text' | 'choice'>('text');
  const [templateOptionsDraft, setTemplateOptionsDraft] = useState<string[]>([]);
  const [templateOptionDraft, setTemplateOptionDraft] = useState('');
  const [rowOptionDrafts, setRowOptionDrafts] = useState<Record<number, string>>({});
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [deactivationPending, setDeactivationPending] = useState(false);
  const [templateTouched, setTemplateTouched] = useState(false);
  const [deactivationConfirmed, setDeactivationConfirmed] = useState(false);

  const addTemplateOption = (rowId: number | null) => {
    const current = rowId === null ? templateOptionDraft : rowOptionDrafts[rowId] ?? '';
    const option = current.trim();
    const definition = rowId === null ? null : templateRows.find((row) => row.id === rowId)?.definition;
    const options = definition?.options ?? templateOptionsDraft;
    const error = !option || option.length > 64 ? t('merchant.catalog.specOptionsLength')
      : options.includes(option) ? t('merchant.catalog.specOptionsDuplicate')
        : options.length >= 20 ? t('merchant.catalog.specOptionsLimit') : null;
    if (error) { setTemplateError(error); return; }
    if (rowId === null) { setTemplateOptionsDraft((values) => [...values, option]); setTemplateOptionDraft(''); }
    else {
      setTemplateRows((rows) => rows.map((row) => row.id === rowId ? { ...row, definition: { ...row.definition, options: [...row.definition.options, option] } } : row));
      setRowOptionDrafts((drafts) => ({ ...drafts, [rowId]: '' })); setTemplateTouched(true);
    }
    setTemplateError(null);
  };

  const addTemplateKey = () => {
    const key = templateDraft.trim(); const options = templateOptionsDraft; const type = templateTypeDraft;
    const definitions = [...templateDefinitions, { key, type, options: type === 'choice' ? options : [] }];
    const error = definitions.length > 30 ? t('merchant.catalog.templateLimit') : !key || key.length > 64
      ? t('merchant.catalog.templateValidation') : type === 'choice' && !options.length ? t('merchant.catalog.specOptionsRequired')
        : new Set(definitions.map((item) => item.key.trim().toLocaleLowerCase())).size !== definitions.length ? t('merchant.catalog.templateValidation') : null;
    if (error) { setTemplateError(error); return; }
    setTemplateRows((rows) => [...rows, { id: ++templateSeq.current, definition: { key, type, options: type === 'choice' ? options : [] } }]);
    setTemplateTouched(true); setTemplateDraft(''); setTemplateOptionsDraft([]); setTemplateOptionDraft(''); setTemplateError(null);
  };

  /**
   * §1.5 — a category may not be offered as its own parent: the edited row and its whole
   * subtree are dropped from the option list (the server rejects the cycle anyway, but the
   * UI must not present it). Depth order keeps a child next to its parent in the list.
   */
  const excludedParents = editing
    ? categorySubtreeIds(categories, editing.id)
    : new Set<string>();
  const parentOptions = flattenCategories(categories).filter(
    (option) => !excludedParents.has(option.category.id),
  );

  const mutation = useMutation({
    mutationFn: async (values: CategoryFormValues) => {
      const sortOrder = Math.max(
        0,
        Number.parseInt(toLatinDigits(values.sortOrder), 10) || 0,
      );
      const nameEn = values.nameEn || null;
      const parentCategoryId = values.parentCategoryId || null;
      const normalizedTemplate: CategoryDefinitionDto[] = templateDefinitions.map(({ key, type, options }) => ({ key: key.trim(), type, options: type === 'choice' ? options : [] }));
      const uniqueTemplate = new Set(normalizedTemplate.map(({ key }) => key.toLocaleLowerCase()));
      if (normalizedTemplate.length > 30 || normalizedTemplate.some(({ key, type, options }) => key.length < 1 || key.length > 64 || (type === 'choice' && (options.length < 1 || options.length > 20 || options.some((option) => option.length < 1 || option.length > 64)))) || uniqueTemplate.size !== normalizedTemplate.length) {
        // Inline on the editor only — never the generic banner (§4.4).
        setTemplateError(t('merchant.catalog.templateValidation'));
        throw { code: 'invalid_specification_template' };
      }
      setTemplateError(null);

      if (editing) {
        // S-5: the stored slug is always resent unchanged; it is never regenerated.
        const { error } = await apiClient.PATCH('/api/v1/merchant/categories/{id}', {
          params: { path: { id: editing.id } },
          body: {
            name: values.name,
            nameEn,
            slug: editing.slug,
            sortOrder,
            isActive: values.isActive,
            ...(templateTouched ? { specificationTemplate: normalizedTemplate } : {}),
            // Never both, never `parentCategoryId: null`: root is an explicit clear.
            ...(parentCategoryId
              ? { parentCategoryId }
              : { clearParentCategory: true }),
          },
        });
        if (error) {
          throw error;
        }
        return;
      }

      // S-1…S-4/S-7: the slug is generated on create only, retried on `slug_taken` only.
      const result = await createCategoryWithGeneratedSlug({
        name: values.name,
        nameEn,
        sortOrder,
        isActive: values.isActive,
        create: async (body) => {
          const { error } = await apiClient.POST('/api/v1/merchant/categories', {
            body: { ...body, parentCategoryId, specificationTemplate: normalizedTemplate },
          });
          if (!error) {
            return {};
          }
          if (extractProblemCode(error) === 'slug_taken') {
            return { code: 'slug_taken' };
          }
          throw error;
        },
      });

      // S-6: three collisions keep the sheet open so the merchant can rename and retry.
      if ('exhausted' in result) {
        throw { code: 'slug_exhausted' };
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'categories'] });
      onClose();
    },
    onError: (error) => {
      triggerHaptic('error');
      // A rejected template is already reported inline on the editor; no banner.
      if (extractProblemCode(error) === 'invalid_specification_template') {
        setServerError(null);
        setTemplateError(t('errors.invalid_specification_template'));
        return;
      }
      setServerError(
        problemText(
          error,
          {
            // L-3 — one slug-taken string for every surface: `errors.slug_taken`.
            slug_taken: t('errors.slug_taken'),
            slug_exhausted: t('merchant.catalog.slugExhausted'),
            validation_failed: t('errors.validation_failed'),
          },
          t('app.errorGeneric'),
        ),
      );
    },
  });

  return (
    <Panel
      title={editing ? t('merchant.catalog.editCategory') : t('merchant.catalog.newCategory')}
      submitLabel={t('common.save')}
      busy={mutation.isPending}
      error={serverError}
      onClose={onClose}
      onSubmit={(event) => {
        if (editing?.isActive && !watch('isActive') && !deactivationConfirmed) {
          event.preventDefault();
          setDeactivationPending(true);
          return;
        }
        void handleSubmit((values) => mutation.mutate(values))(event);
      }}
    >
      <Field
        id="cat-name-fa"
        label={t('merchant.catalog.nameFaLabel')}
        error={errors.name ? t('merchant.catalog.validationName') : null}
      >
        <Input
          id="cat-name-fa"
          required
          aria-invalid={Boolean(errors.name)}
          aria-describedby={errors.name ? 'cat-name-fa-error' : undefined}
          {...register('name')}
        />
      </Field>

      {/* §1.5 — the first option is the root («بدون والد»); it maps to
          `clearParentCategory: true` on save, and self/descendants are never offered. */}
      <Field id="cat-parent" label={t('merchant.catalog.parentCategoryLabel')}>
        <Select id="cat-parent" {...register('parentCategoryId')}>
          <option value="">{t('merchant.catalog.parentCategoryNone')}</option>
          {parentOptions.map(({ category, depth }) => (
            <option key={category.id} value={category.id}>
              {`${'— '.repeat(depth)}${categoryLabel(category, lang)}`}
            </option>
          ))}
        </Select>
      </Field>

      <VisibilityRow
        id="cat-active"
        label={t('merchant.catalog.visibilityLabel')}
        checked={watch('isActive')}
        onChange={(next) => setValue('isActive', next)}
      />

      {deactivationPending ? (
        <div
          role="alert"
          className="space-y-2 rounded-control border border-destructive-soft bg-destructive-soft p-3"
        >
          <p className="text-caption text-destructive-soft-foreground">
            {t('merchant.catalog.deactivateCategoryNotice')}
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDeactivationPending(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setDeactivationPending(false);
                setDeactivationConfirmed(true);
                void handleSubmit((values) => mutation.mutate(values))();
              }}
            >
              {t('common.confirm')}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Persistent state, not just the transition warning: an already-inactive
          category must still explain why its subtree is missing from the shop. */}
      {!deactivationPending && !watch('isActive') ? (
        <p
          role="note"
          className="rounded-control border border-warning-soft bg-warning-soft p-3 text-caption text-warning-foreground"
        >
          {t('merchant.catalog.inactiveCategoryDependencyNotice')}
        </p>
      ) : null}

      <fieldset className="space-y-2">
        <legend className="text-label text-foreground">
          {t('merchant.catalog.templateLabel')}
        </legend>
        <div ref={templateReorder.containerRef} className="space-y-2">
          {(() => {
            const own = new Set(templateKeys.map(normalizeSpecKey));
            const inherited = (editing?.effectiveSpecificationTemplate ?? []).filter((definition) => !own.has(normalizeSpecKey(definition.key))).map((definition) => definition.key);
            return inherited.length ? <p role="note" className="text-caption text-muted-foreground">{t('merchant.catalog.templateInheritedHint', { keys: inherited.join('، ') })}</p> : null;
          })()}
          {templateRows.map((row, index) => (
            <div key={row.id} data-reorder-row className="space-y-2 rounded-control border border-border p-2" data-testid="template-row">
              <div className="space-y-2">
              <div className="flex min-w-0 items-center gap-2">
                <button type="button" aria-label={t('merchant.catalog.dragHandleLabel', { number: index + 1 })} className="min-h-11 min-w-11 touch-none shrink-0" {...templateReorder.getHandleProps(index)}><GripVertical aria-hidden="true" /></button>
                <Input id={`category-template-${row.id}`} value={row.definition.key} maxLength={64} aria-label={t('merchant.catalog.templateKeyLabel', { number: row.id })} className="min-w-0 flex-1 text-base" onChange={(event) => { const value = event.target.value; setTemplateRows((rows) => rows.map((item) => item.id === row.id ? { ...item, definition: { ...item.definition, key: value } } : item)); setTemplateTouched(true); setTemplateError(null); }} />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2 ps-11">
                <Select aria-label={t('merchant.catalog.specTypeLabel')} className="w-full min-w-0" value={row.definition.type} onChange={(event) => { const type = event.target.value as 'text' | 'choice'; setTemplateRows((rows) => rows.map((item) => item.id === row.id ? { ...item, definition: { ...item.definition, type, options: type === 'text' ? [] : item.definition.options } } : item)); setTemplateTouched(true); }}>
                  <option value="text">{t('merchant.catalog.specTypeText')}</option><option value="choice">{t('merchant.catalog.specTypeChoice')}</option>
                </Select>
                <div className="flex shrink-0 items-center">
                  <Button type="button" variant="ghost" size="icon" disabled={index === 0} aria-label={t('merchant.catalog.moveTemplateRowUp', { number: index + 1 })} onClick={() => { setTemplateRows((rows) => moveRow(rows, index, index - 1)); setTemplateTouched(true); }}><ChevronDown className="size-4 rotate-180" aria-hidden="true" /></Button>
                  <Button type="button" variant="ghost" size="icon" disabled={index === templateRows.length - 1} aria-label={t('merchant.catalog.moveTemplateRowDown', { number: index + 1 })} onClick={() => { setTemplateRows((rows) => moveRow(rows, index, index + 1)); setTemplateTouched(true); }}><ChevronDown className="size-4" aria-hidden="true" /></Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={t('merchant.catalog.removeTemplateKey', { number: row.id })} onClick={() => { setTemplateRows((rows) => rows.filter((item) => item.id !== row.id)); setTemplateTouched(true); setTemplateError(null); }}><Trash2 className="size-4" aria-hidden="true" /></Button>
                </div>
              </div>
            </div>
              {row.definition.type === 'choice' ? <div className="space-y-1 ps-11" data-testid="template-options-manager">
                <label htmlFor={`template-option-${row.id}`} className="text-caption text-foreground">{t('merchant.catalog.specOptionsLabel')}</label>
                <div className="flex min-w-0 gap-2">
                  <Input id={`template-option-${row.id}`} className="min-w-0 flex-1" aria-label={t('merchant.catalog.specOptionDraft')} value={rowOptionDrafts[row.id] ?? ''} onChange={(event) => setRowOptionDrafts((drafts) => ({ ...drafts, [row.id]: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addTemplateOption(row.id); } }} />
                  <Button type="button" variant="outline" onClick={() => addTemplateOption(row.id)}>+ {t('merchant.catalog.addSpecOption')}</Button>
                </div>
                <p className="text-caption text-muted-foreground">{t('merchant.catalog.specOptionHelper')}</p>
                <ul className="flex flex-wrap gap-1" aria-label={t('merchant.catalog.specOptionsLabel')}>{row.definition.options.map((option) => <li key={option} className="inline-flex min-h-11 max-w-full items-center gap-1 rounded-full border border-border bg-muted ps-3 pe-0 py-0 text-caption text-foreground"><span className="break-all">{option}</span><button type="button" className="inline-flex size-11 shrink-0 items-center justify-center rounded-full" aria-label={t('merchant.catalog.removeSpecOption', { name: option })} onClick={() => { setTemplateRows((rows) => rows.map((item) => item.id === row.id ? { ...item, definition: { ...item.definition, options: item.definition.options.filter((value) => value !== option) } } : item)); setTemplateTouched(true); }}><X className="size-4" aria-hidden="true" /></button></li>)}</ul>
              </div> : null}
            </div>
          ))}
        </div>
        <div className="space-y-2 rounded-control border border-border p-2" data-testid="template-draft-row">
          <div>
            <Input id="category-template-draft" className="w-full min-w-0 text-base" value={templateDraft} maxLength={64} aria-label={t('merchant.catalog.templateDraftLabel')} onChange={(event) => setTemplateDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addTemplateKey(); } }} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Select aria-label={t('merchant.catalog.specTypeLabel')} className="w-full min-w-0" value={templateTypeDraft} onChange={(event) => setTemplateTypeDraft(event.target.value as 'text' | 'choice')}>
              <option value="text">{t('merchant.catalog.specTypeText')}</option><option value="choice">{t('merchant.catalog.specTypeChoice')}</option>
            </Select>
            <Button type="button" variant="outline" disabled={templateKeys.length >= 30} onClick={addTemplateKey}><Plus className="size-4" aria-hidden="true" />{t('merchant.catalog.addTemplateKey')}</Button>
          </div>
          {templateTypeDraft === 'choice' ? <div className="space-y-1 ps-11" data-testid="template-draft-options-manager">
            <label htmlFor="category-template-option-draft" className="text-caption text-foreground">{t('merchant.catalog.specOptionsLabel')}</label>
            <div className="flex min-w-0 gap-2"><Input id="category-template-option-draft" className="min-w-0 flex-1" aria-label={t('merchant.catalog.specOptionDraft')} value={templateOptionDraft} onChange={(event) => setTemplateOptionDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addTemplateOption(null); } }} /><Button type="button" variant="outline" onClick={() => addTemplateOption(null)}>+ {t('merchant.catalog.addSpecOption')}</Button></div>
            <p className="text-caption text-muted-foreground">{t('merchant.catalog.specOptionHelper')}</p>
            <ul className="flex flex-wrap gap-1" aria-label={t('merchant.catalog.specOptionsLabel')}>{templateOptionsDraft.map((option) => <li key={option} className="inline-flex min-h-11 max-w-full items-center gap-1 rounded-full border border-border bg-muted ps-3 pe-0 py-0 text-caption text-foreground"><span className="break-all">{option}</span><button type="button" className="inline-flex size-11 shrink-0 items-center justify-center rounded-full" aria-label={t('merchant.catalog.removeSpecOption', { name: option })} onClick={() => setTemplateOptionsDraft((values) => values.filter((value) => value !== option))}><X className="size-4" aria-hidden="true" /></button></li>)}</ul>
          </div> : null}
        </div>
        {templateKeys.length >= 30 ? <p className="text-caption text-muted-foreground">{t('merchant.catalog.templateLimit')}</p> : null}
        {templateError ? <p role="alert" className="text-caption text-destructive-soft-foreground">{templateError}</p> : null}
      </fieldset>

      <Disclosure label={t('merchant.catalog.advancedToggle')}>
        <Field id="cat-name-en" label={t('merchant.catalog.nameEnLabel')}>
        <Input id="cat-name-en" dir="ltr" autoComplete="off" {...register('nameEn')} />
      </Field>

      <Field id="cat-order" label={t('merchant.catalog.sortOrderLabel')}>
          <Input
            id="cat-order"
            dir="ltr"
            inputMode="numeric"
            autoComplete="off"
            {...register('sortOrder')}
          />
        </Field>
      </Disclosure>
    </Panel>
  );
}

const productSchema = z
  .object({
    categoryId: z.string().min(1),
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

/** §2.4/§2.9 — the spec sheet's hard caps, mirrored from the server contract. */
const SPEC_MAX_ROWS = 30;
const SPEC_MAX_KEY = 64;
const SPEC_MAX_VALUE = 512;

interface SpecRow {
  id: number;
  key: string;
  value: string;
  definition?: CategoryDefinitionDto;
  values: string[];
}

/** The effective template of one category, normalized to the editor's definition shape. */
function categoryDefinitions(category: CategoryDto | undefined): CategoryDefinitionDto[] {
  return (category?.effectiveSpecificationTemplate ?? category?.specificationTemplate ?? []).map(
    (definition) => ({
      key: definition.key,
      type: definition.type === 'choice' ? 'choice' : 'text',
      options: definition.options ?? [],
    }),
  );
}

/**
 * F6 — the rendered order of a product's spec sheet.
 *
 * A row belongs to the selected category when it carries a `definition` or its key
 * matches one in the effective template. Those rows are pinned in template order;
 * everything else (seller-added rows, and a row left over from a previous category)
 * follows in insertion order. `specRows` stays the single source of truth — this is a
 * pure projection at render time, so the submitted order is the rendered order and no
 * effect ever mutates state to sort it.
 */
function orderSpecRows(
  rows: readonly SpecRow[],
  template: readonly CategoryDefinitionDto[],
): SpecRow[] {
  const slots = new Map<string, number>();
  template.forEach((definition, index) => {
    const key = normalizeSpecKey(definition.key);
    if (key && !slots.has(key)) {
      slots.set(key, index);
    }
  });
  const pinned: { row: SpecRow; slot: number }[] = [];
  const rest: SpecRow[] = [];
  const taken = new Set<number>();
  for (const row of rows) {
    const slot = slots.get(normalizeSpecKey(row.key));
    // A duplicated template key keeps its first row pinned; the copy stays a free row.
    if (slot !== undefined && !taken.has(slot)) {
      taken.add(slot);
      pinned.push({ row, slot });
    } else {
      rest.push(row);
    }
  }
  pinned.sort((left, right) => left.slot - right.slot);
  return [...pinned.map((entry) => entry.row), ...rest];
}

/**
 * §2.4 client mirror — the locale key of the first invalid row, or `null`.
 *
 * The server stays authoritative; this only saves the merchant a round trip. Rules are
 * checked in the order the copy lists them: empty row, length, then duplicate key
 * (case-insensitive after trimming).
 */
function specRowsErrorKey(rows: readonly SpecRow[]): string | null {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.key.trim();
    const value = row.definition?.type === 'choice' ? row.values.join(SPEC_CHOICE_JOIN).trim() : row.value.trim();
    if (row.definition?.type === 'choice' && row.values.some((selected) => !row.definition?.options.includes(selected))) return 'merchant.catalog.specOptionsInvalid';
    if (!key || !value) {
      return 'merchant.catalog.specValidationEmpty';
    }
    if (key.length > SPEC_MAX_KEY || value.length > SPEC_MAX_VALUE) {
      return 'merchant.catalog.specValidationLength';
    }
    const normalized = key.toLowerCase();
    if (seen.has(normalized)) {
      return 'merchant.catalog.specValidationDuplicate';
    }
    seen.add(normalized);
  }
  return null;
}

function ProductPanel({
  tenantKey,
  currency,
  categories,
  editing,
  onClose,
}: {
  tenantKey: string;
  currency: string;
  categories: CategoryDto[];
  editing: ProductDto | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);
  const currencyUnit = getCurrencyUnit(currency, lang);
  const [serverError, setServerError] = useState<string | null>(null);
  const [globalCategoryPath, setGlobalCategoryPath] = useState<string | null>(() => editing?.globalCategoryPathFa ?? null);
  const [globalCategorySlug, setGlobalCategorySlug] = useState<string | null>(null);
  const [taxonomyTouched, setTaxonomyTouched] = useState(false);
  const linkedCategoryPath = editing?.globalCategoryPathFa ?? '';
  const linkedCategorySearch = useQuery({
    queryKey: ['global-taxonomy', 'leaves', linkedCategoryPath],
    enabled: Boolean(editing?.globalCategoryId && linkedCategoryPath && !globalCategorySlug && !taxonomyTouched),
    queryFn: async () => {
      const { globalCategoryIdFromSlug, searchTaxonomyLeaves } = await import('./taxonomy-api');
      const linkedCategoryTitle = linkedCategoryPath.split('/').at(-1)?.trim() ?? '';
      const leaves = await searchTaxonomyLeaves(linkedCategoryTitle);
      const linkedLeaf = leaves.find((leaf) => leaf.pathFa === linkedCategoryPath);
      if (!linkedLeaf || await globalCategoryIdFromSlug(linkedLeaf.slug) !== editing?.globalCategoryId) return null;
      return linkedLeaf;
    },
    staleTime: 60_000,
  });
  useEffect(() => {
    if (taxonomyTouched || !editing?.globalCategoryId || globalCategorySlug || !linkedCategorySearch.data) return;
    setGlobalCategorySlug(linkedCategorySearch.data.slug);
  }, [editing?.globalCategoryId, globalCategorySlug, linkedCategorySearch.data, taxonomyTouched]);
  const [structuredValues, setStructuredValues] = useState<Record<string, string | number | boolean>>(() =>
    Object.fromEntries((editing?.structuredAttributeValues ?? []).flatMap((item) => {
      const value = item.optionCode ?? item.numberValue ?? item.booleanValue ?? item.textValue;
      return value == null ? [] : [[item.attributeCode, value]];
    })),
  );
  const [structuredTypes, setStructuredTypes] = useState<Record<string, string>>(() =>
    Object.fromEntries((editing?.structuredAttributeValues ?? []).map((item) => [item.attributeCode, item.dataType])),
  );
  /**
   * §2.9 — the spec editor lives in local state until Save. `specTouched` is what decides
   * between «send the array» (touched, `[]` clears) and «omit the field» (never touched).
   */
  const specSeq = useRef(0);
  const [specRows, setSpecRows] = useState<SpecRow[]>(() => {
    const rows = (editing?.specifications ?? []).map((spec) => ({
      id: (specSeq.current += 1),
      key: spec.key,
      value: spec.value,
      values: spec.values ?? (spec.value ? splitSpecChoices(spec.value) : []),
    }));
    const categoryId = editing?.categoryId ?? categories[0]?.id;
    const template = categoryDefinitions(categories.find((category) => category.id === categoryId));
    const known = new Set(rows.map((row) => normalizeSpecKey(row.key)));
    const hydrated = rows.map((row) => ({ ...row, definition: template.find((definition) => normalizeSpecKey(definition.key) === normalizeSpecKey(row.key)) }));
    const suggestions = template.filter((definition) => !known.has(normalizeSpecKey(definition.key))).map((definition) => ({ id: (specSeq.current += 1), key: definition.key, value: '', values: [], definition }));
    return [...hydrated, ...suggestions].slice(0, SPEC_MAX_ROWS);
  });
  const [specTouched, setSpecTouched] = useState(false);
  const [specAttempted, setSpecAttempted] = useState(false);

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
      categoryId: editing?.categoryId ?? categories[0]?.id ?? '',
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
  const selectedCategoryId = watch('categoryId');
  /**
   * F6 — the product editor's spec sheet has no drag & drop: rows that come from the
   * selected category are pinned in the category's own template order, their key is
   * read-only, and only the seller's own rows stay free (editable key + removable).
   * `specRows` remains the source of truth; the order is derived here every render so
   * the rendered order is exactly the submitted order.
   */
  const effectiveTemplate = categoryDefinitions(
    categories.find((category) => category.id === selectedCategoryId),
  );
  const inheritedTemplateKeys = new Set(effectiveTemplate.map((definition) => normalizeSpecKey(definition.key)));
  const isInheritedSpecRow = (row: SpecRow): boolean =>
    row.definition != null || inheritedTemplateKeys.has(normalizeSpecKey(row.key));
  const orderedSpecRows = orderSpecRows(specRows, effectiveTemplate);
  // Template keys are suggestions: a row without a value is an unfilled suggestion, so
  // it must neither block saving nor travel as a key with an empty value.
  const effectiveSpecRows = orderedSpecRows.filter((row) => row.definition?.type === 'choice' ? row.values.length > 0 : row.value.trim() !== '');
  const specErrorKey = specRowsErrorKey(effectiveSpecRows);

  const appliedCategoryRef = useRef(selectedCategoryId);
  useEffect(() => {
    if (appliedCategoryRef.current === selectedCategoryId) return;
    appliedCategoryRef.current = selectedCategoryId;
    if (specTouched) return;
    const selected = categories.find((category) => category.id === selectedCategoryId);
    if (!selected?.effectiveSpecificationTemplate?.length && !selected?.specificationTemplate?.length) return;
    setSpecRows((rows) => {
      const known = new Set(rows.map((row) => normalizeSpecKey(row.key)).filter(Boolean));
      const definitions = selected.effectiveSpecificationTemplate ?? selected.specificationTemplate ?? [];
      const missing = definitions.filter((definition) => !known.has(normalizeSpecKey(definition.key))).map((definition): CategoryDefinitionDto => ({ key: definition.key, type: definition.type === 'choice' ? 'choice' : 'text', options: definition.options ?? [] }));
      if (!missing.length) return rows;
      return [...missing.map((definition) => ({ id: ++specSeq.current, key: definition.key, value: '', values: [], definition })), ...rows];
    });
    setSpecTouched(true);
  }, [selectedCategoryId, categories, specTouched]);

  const addSpecRow = () => {
    if (specRows.length >= SPEC_MAX_ROWS) {
      return;
    }
    specSeq.current += 1;
    const id = specSeq.current;
    setSpecRows((rows) => [...rows, { id, key: '', value: '', values: [] }]);
    setSpecTouched(true);
  };

  const changeSpecRow = (id: number, patch: Partial<Pick<SpecRow, 'key' | 'value'>>) => {
    setSpecRows((rows) => rows.map((row) => row.id === id ? { ...row, ...patch, ...(Object.hasOwn(patch, 'key') ? { definition: undefined } : {}) } : row));
    setSpecTouched(true);
  };

  /** Removing the last row leaves `[]`, which the contract reads as «clear the sheet». */
  const removeSpecRow = (id: number) => {
    setSpecRows((rows) => rows.filter((row) => row.id !== id));
    setSpecTouched(true);
  };

  const mutation = useMutation({
    mutationFn: async (values: ProductFormValues) => {
      const sku = values.sku.trim();
      const costPrice = parsedOptionalNumber(values.costPrice);
      // Untouched editor sends nothing; touched sends the whole array in display order (`[]`
      // when the last row was removed, which the contract reads as «clear»).
      const specifications: ProductSpecificationDto[] | null = specTouched
        ? effectiveSpecRows.map((row) => ({ key: row.key.trim(), value: row.definition?.type === 'choice' ? row.values.join(SPEC_CHOICE_JOIN) : row.value.trim(), ...(row.definition?.type === 'choice' && row.values.length ? { values: row.values } : {}) }))
        : null;
      const taxonomyPayload = taxonomyTouched
        ? {
            globalCategoryId: globalCategorySlug
              ? await import('./taxonomy-api').then(({ globalCategoryIdFromSlug }) => globalCategoryIdFromSlug(globalCategorySlug))
              : null,
            structuredAttributeValues: globalCategorySlug
              ? Object.entries(structuredValues).map(([attributeCode, value]) => {
                  const dataType = structuredTypes[attributeCode];
                  if (dataType === 'boolean') return { attributeCode, booleanValue: value === true };
                  if (dataType === 'number') return { attributeCode, numberValue: Number(value) };
                  if (dataType === 'select') return { attributeCode, optionCode: String(value) };
                  return { attributeCode, textValue: String(value) };
                })
              : [],
          }
        : {};
      const body = {
        categoryId: values.categoryId,
        name: values.name,
        nameEn: values.nameEn || null,
        description: values.description.trim() || null,
        price: Number(toLatinDigits(values.price)),
        isActive: values.isActive,
        ...taxonomyPayload,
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
              ...(specifications ? { specifications } : {}),
            },
          })
        : await apiClient.POST('/api/v1/merchant/products', {
            body: {
              ...body,
              stock: Math.max(0, Number.parseInt(toLatinDigits(values.stock), 10) || 0),
              ...(sku ? { sku } : {}),
              ...(costPrice !== null ? { costPrice } : {}),
              ...(specifications ? { specifications } : {}),
            },
          });
      if (result.error) {
        throw result.error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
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

  return (
    <Panel
      title={editing ? t('merchant.catalog.editProduct') : t('merchant.catalog.newProduct')}
      submitLabel={t('common.save')}
      busy={mutation.isPending}
      error={serverError}
      onClose={onClose}
      onSubmit={(event) =>
        void handleSubmit((values) => {
          if (specTouched && specErrorKey) {
            setSpecAttempted(true);
            return;
          }
          mutation.mutate(values);
        })(event)
      }
    >
      <Field id="prod-category" label={t('merchant.catalog.categoryLabel')}>
        <Select id="prod-category" {...register('categoryId')}>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {categoryLabel(category, lang)}
            </option>
          ))}
        </Select>
      </Field>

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
          maxLength={SPEC_MAX_KEY}
          autoComplete="off"
          placeholder="NOOR-1042"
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

      {/* §2.9 + F6 — the spec sheet: rows inherited from the selected category are pinned
          (no drag, no up/down, read-only key), seller rows stay free (editable key, removable).
          One add control, a hard stop at 30 rows, and the §2.4 client mirror underneath.
          Rows submit in the order they are rendered; the whole array goes only once touched.
          b7 §2.6 — a header-less two-column table: the placeholders carry the column
          meaning, so neither «کلید» nor «مقدار» appears anywhere in the editor. */}
      <Suspense fallback={<p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p>}>
        <LazyTaxonomyPicker
          value={globalCategorySlug ?? (taxonomyTouched ? null : editing?.globalCategoryId ?? null)}
          displayPath={globalCategoryPath}
          onChange={(slug, path) => {
            if (slug !== null && (slug === globalCategorySlug || path === globalCategoryPath)) {
              setGlobalCategorySlug(slug);
              setGlobalCategoryPath(path);
              return;
            }
            setTaxonomyTouched(true);
            setGlobalCategorySlug(slug);
            setGlobalCategoryPath(path);
            setStructuredValues({});
            setStructuredTypes({});
          }}
        />
        <LazyTaxonomyAttributes leafSlug={globalCategorySlug} values={structuredValues} onChange={(next, types) => { setTaxonomyTouched(true); setStructuredValues(next); if (types) setStructuredTypes((current) => ({ ...current, ...types })); }} />
      </Suspense>

      <fieldset className="min-w-0 space-y-2">
        <legend className="text-label text-foreground">{t('merchant.catalog.specificationsLabel')}</legend>
        <div data-testid="specification-rows" className="min-w-0 overflow-x-auto pb-24 scroll-mb-24">
          <table data-testid="specification-table" className="w-full table-fixed border-collapse text-start">
            <colgroup>
              <col className="w-[38%]" />
              <col />
            </colgroup>
            <tbody className="divide-y divide-border">
              {orderedSpecRows.map((row, index) => {
                const inherited = isInheritedSpecRow(row);
                const selectedCount = formatNumber(row.values.length, lang);
                const rowName = row.key || String(index + 1);
                return (
                  <tr key={row.id} data-spec-row data-testid="specification-row" data-inherited={inherited ? 'true' : undefined} className="align-top">
                    <td className="p-2 align-top">
                      <Textarea
                        id={`spec-key-${row.id}`}
                        aria-label={`${t('merchant.catalog.specNamePlaceholder')}: ${rowName}`}
                        placeholder={t('merchant.catalog.specNamePlaceholder')}
                        rows={1}
                        className="min-h-11 field-sizing-content break-words disabled:opacity-70"
                        maxLength={SPEC_MAX_KEY}
                        value={row.key}
                        disabled={inherited}
                        onChange={(event) => changeSpecRow(row.id, { key: event.target.value })}
                      />
                    </td>
                    <td className="min-w-0 p-2 align-top">
                      {row.definition?.type === 'choice' ? (
                        <div className="min-w-0 space-y-1">
                          <FilterChips options={row.definition.options.map((option) => ({ value: option, label: option }))} selected={row.values} onToggle={(value) => { setSpecRows((rows) => rows.map((item) => item.id === row.id ? { ...item, values: item.values.includes(value) ? item.values.filter((selected) => selected !== value) : [...item.values, value] } : item)); setSpecTouched(true); }} ariaLabel={t('merchant.catalog.specChoiceGroupLabel', { number: index + 1 })} />
                          <p className="text-caption text-muted-foreground">{t('merchant.catalog.specChoiceHelper')}</p>
                          <p aria-live="polite" className="text-caption tabular-nums text-foreground">{t('merchant.catalog.specChoiceSelectedCount', { count: selectedCount })}</p>
                          <span className="sr-only">{row.values.join(SPEC_CHOICE_JOIN)}</span>
                        </div>
                      ) : <Textarea id={`spec-value-${row.id}`} aria-label={`${t('merchant.catalog.specValuePlaceholder')}: ${rowName}`} placeholder={t('merchant.catalog.specValuePlaceholder')} rows={1} className="min-h-11 field-sizing-content break-words" maxLength={SPEC_MAX_VALUE} value={row.value} onChange={(event) => changeSpecRow(row.id, { value: event.target.value })} />}
                      {inherited ? null : <div className="mt-1 flex justify-end"><Button type="button" variant="ghost" size="icon" className="text-destructive-soft-foreground" aria-label={t('merchant.catalog.removeSpecification')} onClick={() => removeSpecRow(row.id)}><Trash2 className="size-4" aria-hidden="true" /></Button></div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Button type="button" variant="outline" size="sm" className="w-full" disabled={specRows.length >= SPEC_MAX_ROWS} onClick={addSpecRow}>
          <Plus className="size-4 shrink-0" aria-hidden="true" /><span>{t('merchant.catalog.addSpecification')}</span>
        </Button>
        {specRows.length >= SPEC_MAX_ROWS ? <p className="text-caption text-muted-foreground">{t('merchant.catalog.specRowLimit')}</p> : null}
        {specAttempted && specErrorKey ? <p role="status" className="text-caption text-destructive-soft-foreground">{t(specErrorKey)}</p> : null}
      </fieldset>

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
      setServerError(
        problemText(
          error,
          { insufficient_stock: t('merchant.catalog.insufficientStock') },
          t('app.errorGeneric'),
        ),
      );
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
