import '@/shared/lib/i18n-v030c';
// v0.4.0 §2.7 — the copy for the flag-gated order-ops surfaces. It lives in its own
// lazy bundle (never in eager `en.json`/`fa.json`): the entry chunk has 161 B of
// headroom, and this page chunk is loaded only when the orders route is visited.
import '@/shared/lib/i18n-v040';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  MapPin,
  RefreshCw,
  Search,
  ShoppingBag,
  Truck,
  Upload,
  X,
} from '@/shared/ui/icons';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { usePermissions } from '@/features/auth/permissions';
import { apiClient, extractProblemCode, problemMessage } from '@/shared/api/client';
import { OrderDigitalCard } from '@/features/merchant/digital/OrderDigitalCard';
import { cn } from '@/shared/lib/cn';
import {
  buildTelegramChatUrl,
  formatDate,
  formatDateTime,
  isValidOptionalTelegramUsername,
  normalizeTelegramUsername,
  formatMoney,
  formatNumber,
  formatOrderCode,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, openTelegramLink, triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { FilterToolbar } from '@/shared/ui/filter-toolbar';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Pagination } from '@/shared/ui/pagination';
import { PaymentStatusBadge } from '@/shared/ui/payment-badge';
import { ModalDialog } from '@/shared/ui/dialog';
import { SegmentedControl } from '@/shared/ui/segmented-control';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { EmptyState, ErrorState } from '@/shared/ui/state-views';
import { OrderStatusBadge, type OrderStatusValue } from '@/shared/ui/status-badge';
import type { components, operations } from '@/types/api';
import {
  getNextOrderStatuses,
  invalidateOrderCaches,
  MAX_CARRIER_LENGTH,
  ORDER_STATUS_LIST,
  orderHasDeliveryAddress,
} from './merchant-state';
import { ReceiptReviewPanel } from './ReceiptReviewPanel';
import type { AdvancedFilters, OrderFilterStatusOption } from './OrderFilterSheet';
import { OrderBulkBar } from './OrderBulkBar';
import '@/shared/lib/i18n-v040';
import '@/shared/lib/i18n-v070-merchant-a';
// v0.7.0 §2.9 — the variant snapshot on each order line.
import '@/shared/lib/i18n-v070-variants';
import { MERCHANT_FEATURE, useMerchantFeatures } from './useMerchantFeatures';

/*
 * v0.3.0-c — the three heavy surfaces stay out of this page's chunk: the filter
 * drawer (three facet queries), the bulk-status dialog and the print preview
 * (print-data + the generated document). Only their text-free shells are linked
 * eagerly; `router.tsx` and `MerchantLayout.tsx` import nothing new at all.
 */
const OrderFilterSheet = lazy(() =>
  import('./OrderFilterSheet').then((module) => ({ default: module.OrderFilterSheet })),
);
const OrderBulkStatusDialog = lazy(() =>
  import('./OrderBulkStatusDialog').then((module) => ({ default: module.OrderBulkStatusDialog })),
);
const OrderPrintDialog = lazy(() =>
  import('./OrderPrintDialog').then((module) => ({ default: module.OrderPrintDialog })),
);
// v0.4.0 §2.5/§2.6 — the two new flag-gated surfaces are separate chunks, so a shop
// with the flags off pays nothing for them beyond the two `lazy(() => import())`
// wrappers this page already carries.
const QuickOrderTable = lazy(() =>
  import('./QuickOrderTable').then((module) => ({ default: module.QuickOrderTable })),
);
const TrackingImportDialog = lazy(() =>
  import('./TrackingImportDialog').then((module) => ({ default: module.TrackingImportDialog })),
);

type OrderDetail = components['schemas']['OrderDetailDto'];
type OrdersPage = components['schemas']['PagedResultOfOrderSummaryDto'];
type OrdersListQuery = NonNullable<operations['Merchant_Orders_List']['parameters']['query']>;

/**
 * TASKS.md C4-5..C4-9 (chunk-4 wave C4-B) — merchant orders: status tabs with
 * real counts (six cached `pageSize=1` queries; "All" from the unfiltered list;
 * a failed count shows no number, never a fake zero), rows as `main ol > li`
 * with a 44 px expand button whose region holds the detail grid moved out of the
 * deleted modal path (L2), and optimistic transitions (ADR §6.4: snapshot,
 * patch, rollback, inline `role="status"` failure, 409 refetch).
 *
 * W6-5 — each row is its own card in a `space-y-3` list (no `divide-y`, no
 * trailing divider, W6-2). W7-7 rebuilds the closed card as three independent
 * full-width rows: the `#code` (an LTR-isolated `<bdi>`, never a `dir`-flipped
 * block) and the total bracket row 1, the name/date/city line owns row 2, and
 * the two status axes plus the disclosure toggle share row 3 — so a nine-digit
 * total can no longer squeeze the customer line. The paginator is the only
 * footer and renders nothing when a single page holds every order.
 *
 * W7-9/W7-11 — the card-to-card receipt review (bank banner, header, receipt
 * thumbnail + lightbox, rejection reason, approve / reject) is one shared
 * `ReceiptReviewPanel`, rendered here inside the expanded region and by the
 * dashboard's «بررسی فیش» modal.
 *
 * W6-6 — the debounced (~300 ms) search box writes `q` to the server, and the
 * payment axis moved server-side (`paymentStatus`) too: one query key carries
 * every filter, so the list, the six per-status counts and the "All" total all
 * come from the same server-side scope and no page-local filtering/subtraction
 * is left.
 */

/** Payment statuses in the order they are offered as filter chips. */
const PAYMENT_FILTER_ORDER = ['AwaitingReceipt', 'ReceiptSubmitted', 'Verified', 'Rejected'] as const;
type PaymentFilterValue = (typeof PAYMENT_FILTER_ORDER)[number];

/** `~300 ms` is the repo-wide debounce for server-backed search boxes. */
const SEARCH_DEBOUNCE_MS = 300;
/** v0.4.0 §2.5 — the quick table shows one page of at most this many rows. */
const QUICK_TABLE_PAGE_SIZE = 100;

type OrdersFilters = {
  status?: OrderStatusValue;
  payment?: PaymentFilterValue;
  search: string;
  advanced: AdvancedFilters;
};

/** Wave 9 §3.2 + v0.3.0-c §3.1 — the axes the sheet edits before «اعمال فیلتر». */
interface OrdersFilterDraft {
  status: OrderStatusValue | undefined;
  payment: PaymentFilterValue | undefined;
  advanced: AdvancedFilters;
}

const EMPTY_ORDER_FILTERS: OrdersFilterDraft = {
  status: undefined,
  payment: undefined,
  advanced: {},
};

/** Compact, stable cache-key fragment for the advanced axes (incl. v0.4.0's four). */
function advancedScopeKey(advanced: AdvancedFilters): string {
  return [
    advanced.province,
    advanced.city,
    advanced.globalCategoryId,
    advanced.productId,
    advanced.fromDate,
    advanced.toDate,
    advanced.statuses?.join(','),
    advanced.paymentMethods?.join(','),
    advanced.hasTracking,
    advanced.carrier?.trim(),
  ]
    .map((value) => value ?? '')
    .join('|');
}

/** `yyyy-mm-dd` sorts lexicographically, so this needs no Date parsing. */
function isInvertedRange(advanced: AdvancedFilters): boolean {
  return Boolean(advanced.fromDate && advanced.toDate && advanced.fromDate > advanced.toDate);
}

/**
 * One `GET /merchant/orders` query, filters composed exactly as the backend
 * expects. Empty axes are omitted (an empty `paymentStatus` string would parse
 * to nothing server-side and answer 400), so a plain unfiltered list is still
 * byte-for-byte the pre-W6-6 request.
 *
 * v0.3.0-c §3.1 — the six advanced axes ride along in the same object, and the
 * two day bounds become the ISO instants the endpoint filters on. An inverted
 * range (`fromDate > toDate`) is dropped here, at the transport edge: the sheet
 * already blocks «اعمال فیلتر», and no caller can turn that into the server's
 * `400 invalid_date_range`.
 */
function buildOrdersQuery(
  page: number,
  pageSize: number,
  filters: OrdersFilters,
): OrdersListQuery {
  const query: OrdersListQuery = { page, pageSize };
  if (filters.status) {
    query.status = filters.status;
  }
  if (filters.payment) {
    query.paymentStatus = filters.payment;
  }
  const term = filters.search.trim();
  if (term) {
    query.q = term;
  }
  const { province, city, globalCategoryId, productId, fromDate, toDate } = filters.advanced;
  if (province) {
    query.province = province;
  }
  if (city) {
    query.city = city;
  }
  if (globalCategoryId) {
    query.globalCategoryId = globalCategoryId;
  }
  if (productId) {
    query.productId = productId;
  }
  if (!isInvertedRange(filters.advanced)) {
    if (fromDate) {
      query.fromDate = `${fromDate}T00:00:00.000Z`;
    }
    if (toDate) {
      query.toDate = `${toDate}T23:59:59.999Z`;
    }
  }
  // v0.4.0 §2.3 — the four multi-value axes. Comma-joined strings, exactly as the
  // endpoint parses them; an empty array is omitted so the unfiltered request keeps
  // its pre-v0.4.0 shape. A carrier is a trimmed contains-match, capped at 64 chars
  // (the server's own limit) rather than truncated silently mid-word.
  const { statuses, paymentMethods, hasTracking, carrier } = filters.advanced;
  if (statuses && statuses.length > 0) {
    query.statuses = statuses.join(',');
  }
  if (paymentMethods && paymentMethods.length > 0) {
    query.paymentMethods = paymentMethods.join(',');
  }
  if (hasTracking) {
    query.hasTracking = hasTracking === 'with';
  }
  const carrierTerm = carrier?.trim().slice(0, MAX_CARRIER_LENGTH);
  if (carrierTerm) {
    query.carrier = carrierTerm;
  }
  return query;
}

async function fetchOrdersPage(page: number, pageSize: number, filters: OrdersFilters) {
  const { data, error } = await apiClient.GET('/api/v1/merchant/orders', {
    params: { query: buildOrdersQuery(page, pageSize, filters) },
  });
  if (error || !data) {
    throw new Error('Failed to load orders');
  }
  return data;
}

/**
 * Nudges every cached total for one status (all `q`/`paymentStatus` variants),
 * only where that count is already real.
 */
function bumpCount(
  queryClient: QueryClient,
  tenantKey: string,
  status: string,
  delta: number,
) {
  queryClient.setQueriesData<number>(
    { queryKey: ['merchant', tenantKey, 'order-count', status] },
    (current) => (typeof current === 'number' ? Math.max(0, current + delta) : current),
  );
}

/** Machine reasons that must never reach the UI (known ones are mapped to i18n keys above). */
const SYSTEM_REASON_CODE = /^[a-z0-9]+(?:_[a-z0-9]+)+$/i;
const SYSTEM_REASON_PHRASES = new Set(['order placed.', 'order placed', 'payment verified.', 'auto confirmed.']);

/**
 * B10: an unknown `reason` reaches the timeline only when a human wrote it.
 * Enumerated codes and the English system boilerplate the backend still emits
 * (`auto_confirmed`, `Order placed.`) are dropped; a merchant note — Persian or
 * English — is kept verbatim, because hiding what the merchant typed is a
 * feature loss.
 */
function asMerchantProse(reason: string | null | undefined): string | null {
  const text = reason?.trim();
  if (!text) return null;
  if (SYSTEM_REASON_CODE.test(text)) return null;
  if (SYSTEM_REASON_PHRASES.has(text.toLowerCase())) return null;
  return text;
}

/** One cached per-status total; `enabled` is decided by the caller (C4-A3). */
function useOrderStatusCount(
  tenantKey: string,
  status: OrderStatusValue,
  enabled: boolean,
  payment?: PaymentFilterValue,
  search = '',
  advanced: AdvancedFilters = {},
) {
  const scope = search.trim();
  const advancedKey = advancedScopeKey(advanced);
  return useQuery({
    queryKey: [
      'merchant',
      tenantKey,
      'order-count',
      status,
      payment ?? 'any',
      scope,
      advancedKey,
    ] as const,
    queryFn: async () =>
      toNumber((await fetchOrdersPage(1, 1, { status, payment, search: scope, advanced })).total),
    enabled,
    staleTime: 60_000,
  });
}

export function MerchantOrdersPage() {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  const lang = normalizeLanguage(i18n.language);
  // v0.8.0 §7.2 — one gate for the whole page. `orders.read` is the route gate;
  // `orders.manage` decides which *commits* are painted. Everything that only
  // reads (list, detail, filters, print, both previews) stays enabled.
  const { can } = usePermissions();
  const canManageOrders = can('orders.manage');
  const readOnly = !canManageOrders;
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';
  const [searchParams, setSearchParams] = useSearchParams();
  const [deepOrderId, setDeepOrderId] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<OrderStatusValue | undefined>(undefined);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilterValue | undefined>(undefined);
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  /** `null` = the filter sheet is closed; otherwise its uncommitted draft. */
  const [filterDraft, setFilterDraft] = useState<OrdersFilterDraft | null>(null);
  /** v0.3.0-c §3.1 — the committed advanced axes (province/city/category/product/dates). */
  const [advancedFilters, setAdvancedFilters] = useState<AdvancedFilters>({});
  /** v0.3.0-c §3.2 — selection mode, the ids picked on this page, and the two bulk actions. */
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkStatusOpen, setBulkStatusOpen] = useState(false);
  /** `null` = the print preview is closed; otherwise the ids it was opened for. */
  const [printOrderIds, setPrintOrderIds] = useState<string[] | null>(null);
  /** v0.4.0 §2.5 — list ⇄ table view; a session preference, deliberately not persisted. */
  const [view, setView] = useState<'list' | 'table'>('list');
  const [importOpen, setImportOpen] = useState(false);
  /** v0.4.0 §2.4 — flags are per shop; a 403/404 degrades to "everything off". */
  const features = useMerchantFeatures(tenantKey);
  const quickTableEnabled = features.has(MERCHANT_FEATURE.quickTable);
  const bulkAtomicEnabled = features.has(MERCHANT_FEATURE.bulkAtomic);
  const importEnabled = features.has(MERCHANT_FEATURE.trackingImport);

  useEffect(() => {
    const params = new URLSearchParams(searchParams);
    const orderId = params.get('orderId');
    const payment = params.get('payment');
    const status = params.get('status');
    if (orderId) setDeepOrderId(orderId);
    if (payment && PAYMENT_FILTER_ORDER.includes(payment as PaymentFilterValue)) setPaymentFilter(payment as PaymentFilterValue);
    if (status && ORDER_STATUS_LIST.includes(status as OrderStatusValue)) setStatusFilter(status as OrderStatusValue);
    // B8: `orderId` stays in the URL while the detail dialog is open — only closing it
    // (or using the × in the dialog) removes that one key, so a reload, a back
    // navigation or a shared link reopens the same order. Filter keys are consumed
    // independently and never take `orderId` with them.
    if (payment && PAYMENT_FILTER_ORDER.includes(payment as PaymentFilterValue)) params.delete('payment');
    if (status && ORDER_STATUS_LIST.includes(status as OrderStatusValue)) params.delete('status');
    if (params.toString() !== new URLSearchParams(searchParams).toString()) {
      setSearchParams(params, { replace: true });
    }
  // Apply incoming links once when the list mounts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // W6-6 — the input stays instant for typing; only the debounced term reaches
  // the query key, so a 5-character search costs one request, not five.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchTerm(searchInput);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchInput]);

  const activeFilters: OrdersFilters = {
    status: statusFilter,
    payment: paymentFilter,
    search: searchTerm,
    advanced: advancedFilters,
  };

  const ordersQuery = useQuery({
    queryKey: [
      'merchant',
      tenantKey,
      'orders',
      page,
      statusFilter ?? 'all',
      paymentFilter ?? 'any',
      searchTerm.trim(),
      // The advanced axes are one fragment, so the key stays a flat tuple and the
      // sheet's display names (categoryName/productTitle) never churn the cache.
      advancedScopeKey(advancedFilters),
    ],
    queryFn: () => fetchOrdersPage(page, 20, activeFilters),
  });

  // v0.4.0 §2.5 — the compact grid reads the *same* scope through the *same* list
  // endpoint, one page of at most 100 rows. It is built here (not inside the table)
  // so the query it sends and the key it caches under both derive from the committed
  // filters, exactly like the paged list above.
  const quickTableQuery = useMemo(
    () => buildOrdersQuery(1, QUICK_TABLE_PAGE_SIZE, activeFilters),
    // `activeFilters` is rebuilt each render; the four inputs are what it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [statusFilter, paymentFilter, searchTerm, advancedFilters],
  );

  // Six real per-status totals (request §6.2): ordinary `useQuery` calls, in
  // ORDER_STATUS_LIST order. `pageSize=1` keeps each call cheap and a failed
  // one never blocks the list or the other tabs. They carry the same `q` /
  // `paymentStatus` scope as the list, so a count never describes a different
  // result set than the rows under it.
  const countEnabled = Boolean(activeShop);
  const countPending = useOrderStatusCount(tenantKey, 'Pending', countEnabled, paymentFilter, searchTerm, advancedFilters);
  const countConfirmed = useOrderStatusCount(tenantKey, 'Confirmed', countEnabled, paymentFilter, searchTerm, advancedFilters);
  const countPreparing = useOrderStatusCount(tenantKey, 'Preparing', countEnabled, paymentFilter, searchTerm, advancedFilters);
  const countShipped = useOrderStatusCount(tenantKey, 'Shipped', countEnabled, paymentFilter, searchTerm, advancedFilters);
  const countDelivered = useOrderStatusCount(tenantKey, 'Delivered', countEnabled, paymentFilter, searchTerm, advancedFilters);
  const countCancelled = useOrderStatusCount(tenantKey, 'Cancelled', countEnabled, paymentFilter, searchTerm, advancedFilters);
  const countQueries = [
    countPending,
    countConfirmed,
    countPreparing,
    countShipped,
    countDelivered,
    countCancelled,
  ];

  // Wave 9 §3.2 — the tab strip is gone. The six per-status totals are now the
  // sheet's option numbers, still from the same cached `pageSize=1` queries scoped
  // to the current `q`/`paymentStatus`, so a count never describes a different
  // result set than the rows under it.
  const statusOptions: OrderFilterStatusOption[] = ORDER_STATUS_LIST.map((status, index) => ({
    value: status,
    label: t(`orders.statuses.${status}`),
    count: countQueries[index]?.isError ? undefined : countQueries[index]?.data,
  }));

  const committedFilters: OrdersFilterDraft = {
    status: statusFilter,
    payment: paymentFilter,
    advanced: advancedFilters,
  };
  /** The advanced axes, counted the way the removable chip row renders them. */
  const advancedFilterCount = [
    advancedFilters.province,
    advancedFilters.city,
    advancedFilters.globalCategoryId,
    advancedFilters.productId,
    advancedFilters.fromDate || advancedFilters.toDate ? 'range' : undefined,
    // v0.4.0 §2.3 — one count per group, matching the one chip per group below.
    advancedFilters.statuses?.length ? 'statuses' : undefined,
    advancedFilters.paymentMethods?.length ? 'paymentMethods' : undefined,
    advancedFilters.hasTracking,
    advancedFilters.carrier?.trim() ? 'carrier' : undefined,
  ].filter(Boolean).length;
  const activeFilterCount =
    [statusFilter !== undefined, paymentFilter !== undefined].filter(Boolean).length +
    advancedFilterCount;

  const commitFilters = (next: OrdersFilterDraft) => {
    setStatusFilter(next.status);
    setPaymentFilter(next.payment);
    setAdvancedFilters(next.advanced);
    setPage(1);
  };

  /**
   * Removing one chip drops exactly the ids that belonged to it: a province takes
   * its dependent city with it, and a category/product pair keeps its display name
   * and id in step. Each removal re-reads from page 1, like every other filter.
   */
  const removeAdvancedFilter = (
    axis:
      | 'province'
      | 'city'
      | 'category'
      | 'product'
      | 'range'
      | 'statuses'
      | 'paymentMethods'
      | 'hasTracking'
      | 'carrier',
  ) => {
    setAdvancedFilters((current) => {
      const next: AdvancedFilters = { ...current };
      if (axis === 'province') {
        delete next.province;
        delete next.city;
      }
      if (axis === 'city') {
        delete next.city;
      }
      if (axis === 'category') {
        delete next.globalCategoryId;
        delete next.categoryName;
      }
      if (axis === 'product') {
        delete next.productId;
        delete next.productTitle;
      }
      if (axis === 'range') {
        delete next.fromDate;
        delete next.toDate;
      }
      if (axis === 'statuses') {
        delete next.statuses;
      }
      if (axis === 'paymentMethods') {
        delete next.paymentMethods;
      }
      if (axis === 'hasTracking') {
        delete next.hasTracking;
      }
      if (axis === 'carrier') {
        delete next.carrier;
      }
      return next;
    });
    setPage(1);
  };

  const rangeLabel = [advancedFilters.fromDate, advancedFilters.toDate]
    .filter((value): value is string => Boolean(value))
    .join(' – ');
  const advancedChips: { key: string; label: string; remove: () => void }[] = [];
  if (advancedFilters.province) {
    advancedChips.push({
      key: 'province',
      label: advancedFilters.province,
      remove: () => removeAdvancedFilter('province'),
    });
  }
  if (advancedFilters.city) {
    advancedChips.push({
      key: 'city',
      label: advancedFilters.city,
      remove: () => removeAdvancedFilter('city'),
    });
  }
  if (advancedFilters.globalCategoryId) {
    advancedChips.push({
      key: 'category',
      label: advancedFilters.categoryName ?? t('orders.filters.category'),
      remove: () => removeAdvancedFilter('category'),
    });
  }
  if (advancedFilters.productId) {
    advancedChips.push({
      key: 'product',
      label: advancedFilters.productTitle ?? t('orders.filters.product'),
      remove: () => removeAdvancedFilter('product'),
    });
  }
  if (rangeLabel) {
    advancedChips.push({
      key: 'range',
      label: rangeLabel,
      remove: () => removeAdvancedFilter('range'),
    });
  }
  // v0.4.0 §2.3 — one chip per new axis group: the count is the group's cardinality,
  // so the row stays readable at 360 px where six status chips would wrap to nothing.
  if (advancedFilters.statuses?.length) {
    advancedChips.push({
      key: 'statuses',
      label: t('filters.statusesMulti.chip', { count: advancedFilters.statuses.length }),
      remove: () => removeAdvancedFilter('statuses'),
    });
  }
  if (advancedFilters.paymentMethods?.length) {
    advancedChips.push({
      key: 'paymentMethods',
      label: t('filters.paymentMethodsMulti.chip', { count: advancedFilters.paymentMethods.length }),
      remove: () => removeAdvancedFilter('paymentMethods'),
    });
  }
  if (advancedFilters.hasTracking) {
    advancedChips.push({
      key: 'hasTracking',
      label: t(
        advancedFilters.hasTracking === 'with'
          ? 'filters.hasTracking.with'
          : 'filters.hasTracking.without',
      ),
      remove: () => removeAdvancedFilter('hasTracking'),
    });
  }
  if (advancedFilters.carrier?.trim()) {
    advancedChips.push({
      key: 'carrier',
      label: t('filters.carrier.chip', { name: advancedFilters.carrier.trim() }),
      remove: () => removeAdvancedFilter('carrier'),
    });
  }

  // The orders endpoint has no `sortBy`: newest-first is the only ordering it
  // serves, so the menu states that single server ordering instead of inventing an
  // «oldest» that could only be applied to the rows of one page.
  const sortOptions = [{ value: 'newest', label: t('sort.newest') }];

  const handleCopyStorefrontLink = async () => {
    const miniAppUrl = activeShop?.miniAppUrl;
    if (!miniAppUrl) {
      return;
    }
    const ok = await copyTextToClipboard(miniAppUrl);
    if (ok) {
      triggerHaptic('success');
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const items = ordersQuery.data?.items ?? [];

  // v0.4.0 §2.4 — the concurrency tokens of the rows the merchant can actually see.
  // The bulk apply echoes them back as `expectedRowVersions`, so an order that changed
  // in another tab rejects the batch instead of being overwritten; ids without a token
  // (never loaded) are simply omitted.
  const rowVersions = useMemo(() => {
    const map: Record<string, number | string> = {};
    for (const order of ordersQuery.data?.items ?? []) {
      map[order.id] = order.rowVersion;
    }
    return map;
  }, [ordersQuery.data]);

  // v0.3.0-c §3.2 — selection lives on this page and nowhere else: ids are pruned
  // whenever the committed scope changes, so «انتخاب همهٔ این صفحه» can never send
  // an order the merchant can no longer see.
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allPageSelected = items.length > 0 && items.every((order) => selectedSet.has(order.id));

  const listScope = [
    page,
    statusFilter ?? '',
    paymentFilter ?? '',
    searchTerm.trim(),
    advancedScopeKey(advancedFilters),
  ].join('|');

  useEffect(() => {
    setSelectedIds([]);
  }, [listScope]);

  const toggleSelected = (orderId: string) => {
    setSelectedIds((current) =>
      current.includes(orderId)
        ? current.filter((id) => id !== orderId)
        : [...current, orderId],
    );
  };

  const toggleSelectionMode = () => {
    setSelectionMode((current) => !current);
    setSelectedIds([]);
  };

  const selectAllOnPage = () => {
    setSelectedIds(allPageSelected ? [] : items.map((order) => order.id));
  };

  // The payment axis is server-side now, so the chip set is the fixed enum in
  // its reading order — never "only the values visible on this page".
  const paymentOptions = PAYMENT_FILTER_ORDER.map((value) => ({
    value,
    label: t(`orders.paymentStatuses.${value}`),
  }));
  const hasActiveFilter = Boolean(
    statusFilter || paymentFilter || searchTerm.trim() || advancedFilterCount > 0,
  );
  /**
   * v0.5.0 item 6 — bulk selection lives on the filter toolbar row now, so it is
   * only offered where selection has rows to act on: the list view, after the page
   * resolved with at least one order.
   */
  const showBulkControls =
    view === 'list' && !ordersQuery.isLoading && !ordersQuery.isError && items.length > 0;

  return (
    <div className="w-full max-w-full min-w-0 space-y-4 overflow-x-clip">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-section-title text-foreground">{t('orders.title')}</h1>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void ordersQuery.refetch()}
        >
          <RefreshCw className="size-4" aria-hidden="true" />
          <span>{t('common.refresh')}</span>
        </Button>
      </div>

      {/* W6-6 — server-backed search, clear button 44 px, `ps-9`/`pe-11` keep the
          glyph and the ✕ off the text.
          W8-9 — no `dir="auto"`: an empty `dir="auto"` input resolves to LTR, which
          started the Persian placeholder on the left while the icon sat on the right
          (and flipped `ps-9` to the wrong side). The input now inherits the page
          direction, `text-start` puts the text next to the icon, and English still
          starts at the left. */}
      <div className="relative">
        <Search
          className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder={t('orders.searchPlaceholder')}
          aria-label={t('common.search')}
          className="ps-9 pe-11 text-start"
        />
        {searchInput ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('orders.searchClear')}
            onClick={() => {
              setSearchInput('');
              setSearchTerm('');
              setPage(1);
            }}
            className="absolute end-0 top-1/2 -translate-y-1/2 text-muted-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {/* Wave 9 §3.2 — the scrolling status tabs and the payment chip row collapsed
          into the one shared toolbar: a sort menu, one «فیلترها» control carrying the
          active-filter count, and the live total of the current scope. Both axes now
          live in the sheet, and the list starts directly under this row. */}
      <FilterToolbar
        sortOptions={sortOptions}
        sortValue="newest"
        onSortChange={() => undefined}
        activeCount={activeFilterCount}
        onOpenFilters={() => setFilterDraft(committedFilters)}
        leading={
          showBulkControls ? (
            <>
              <Button
                type="button"
                variant={selectionMode ? 'secondary' : 'outline'}
                size="sm"
                className="min-h-11 shrink-0"
                aria-pressed={selectionMode}
                onClick={toggleSelectionMode}
              >
                {t('orders.bulk.select')}
              </Button>
              {selectionMode ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="min-h-11 shrink-0"
                  aria-pressed={allPageSelected}
                  onClick={selectAllOnPage}
                >
                  {t('orders.bulk.selectAllPage')}
                </Button>
              ) : null}
            </>
          ) : null
        }
        trailing={
          ordersQuery.data
            ? t('common.itemsCount', { count: formatNumber(ordersQuery.data.total, lang) })
            : undefined
        }
      />

      {/* §5.1 — one action row for the whole list view. The quick filters used to sit
          above the search field and the view toggle/import buttons below the toolbar,
          which put four stacked control bars between the page title and the first
          order row on a 375 px screen. They now share a single wrapping row: quick
          filters, then the view toggle, then the bulk-import entry. */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Single-line short copy instead of «<group> · <status>», which wrapped onto
            two lines and read as two different filters. Each button still sets exactly
            one axis and resets the other, back on page 1. */}
        <Button type="button" variant="outline" size="sm" className="min-h-11 shrink-0 whitespace-nowrap" onClick={() => { setPaymentFilter('ReceiptSubmitted'); setStatusFilter(undefined); setPage(1); }}>
          {t('orders.quick.pendingReceipt')}
        </Button>
        <Button type="button" variant="outline" size="sm" className="min-h-11 shrink-0 whitespace-nowrap" onClick={() => { setStatusFilter('Pending'); setPaymentFilter(undefined); setPage(1); }}>
          {t('orders.quick.pendingApproval')}
        </Button>
        {quickTableEnabled ? (
          <SegmentedControl<'list' | 'table'>
            ariaLabel={t('orders.quick.toggle')}
            size="sm"
            value={view}
            onChange={setView}
            options={[
              { value: 'list', label: t('orders.quick.toggleList') },
              { value: 'table', label: t('orders.quick.toggle') },
            ]}
          />
        ) : null}
        {importEnabled ? (
          /* «ورود رهگیری» read as if it imported a single code; the button opens a
             bulk CSV/XLSX picker, so it says so. */
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 shrink-0"
            onClick={() => setImportOpen(true)}
          >
            <Upload className="size-4" aria-hidden="true" />
            <span>{t('merchant.orders.bulkTrackingAction')}</span>
          </Button>
        ) : null}
      </div>

      {advancedChips.length > 0 ? (
        <ul className="flex flex-wrap items-center gap-2" aria-label={t('orders.filters.title')}>
          {advancedChips.map((chip) => (
            <li key={chip.key}>
              <span className="inline-flex min-h-11 items-center gap-1 rounded-full border border-border bg-card ps-3 pe-1 text-caption text-foreground">
                <span className="max-w-40 truncate tabular-nums">{chip.label}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
                  aria-label={t('orders.filters.removeFilter', { name: chip.label })}
                  onClick={chip.remove}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="w-full max-w-full min-w-0 space-y-3 overflow-x-clip">
        {view === 'table' && quickTableEnabled ? (
          <Suspense fallback={<SkeletonGroup variant="row" count={4} />}>
            <QuickOrderTable
              tenantKey={tenantKey}
              query={quickTableQuery}
              readOnly={readOnly}
              onOpenOrder={(orderId) => setExpandedId(orderId)}
            />
          </Suspense>
        ) : ordersQuery.isLoading ? (
          <SkeletonGroup variant="row" count={4} />
        ) : ordersQuery.isError ? (
          <ErrorState onRetry={() => void ordersQuery.refetch()} />
        ) : !ordersQuery.data || items.length === 0 ? (
          <EmptyState
            icon={<ShoppingBag className="size-6" aria-hidden="true" />}
            title={hasActiveFilter ? t('app.emptyTitle') : t('orders.emptyAll')}
            description={hasActiveFilter ? t('orders.empty') : t('orders.emptyAllHint')}
            action={
              !hasActiveFilter && activeShop?.miniAppUrl ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopyStorefrontLink()}
                >
                  {copiedLink ? (
                    <Check className="size-4 text-success-foreground" aria-hidden="true" />
                  ) : (
                    <Copy className="size-4" aria-hidden="true" />
                  )}
                  <span>{copiedLink ? t('merchant.linkCopied') : t('merchant.copyShopLink')}</span>
                </Button>
              ) : null
            }
          />
        ) : (
          <>
          <ol className={cn('space-y-3', selectionMode && 'pb-44')}>
              {items.map((order) => {
                const isOpen = expandedId === order.id;
                return (
                  <li
                    key={order.id}
                    className="space-y-2 rounded-control border border-border bg-card p-3"
                  >
                    {/* v0.3.0-c §3.2 — selection mode adds one labelled 44 px row per
                        card; the native checkbox keeps Space/Enter behaviour and the
                        label text carries the order number for screen readers. */}
                    {selectionMode ? (
                      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-caption text-muted-foreground">
                        {/* v0.3.0-c audit fix — a bare 16 px input fails both the 44x44 touch
                            target and the 16 px input-fonts rule. The native input now fills a
                            44 px hit box (invisible, keeps Space/Enter + form semantics) and a
                            sibling span draws the 20 px box, driven by `peer-checked`. */}
                        <span className="relative grid size-11 shrink-0 place-items-center">
                          <input
                            type="checkbox"
                            className="peer absolute inset-0 m-0 size-11 cursor-pointer appearance-none rounded-control text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                            checked={selectedSet.has(order.id)}
                            onChange={() => toggleSelected(order.id)}
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none grid size-5 place-items-center rounded-[4px] border border-border bg-card text-primary-foreground peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100"
                          >
                            <Check className="size-3.5" />
                          </span>
                        </span>
                        <span dir="auto">
                          {t('orders.bulk.selectOrder', {
                            number: `#${formatOrderCode(order.id, order.orderNumber, lang)}`,
                          })}
                        </span>
                      </label>
                    ) : null}
                    {/* W7-7 — three independent full-width rows. Row 1: the code at the
                        start edge (an LTR-isolated `<bdi>`, never a `dir`-flipped block)
                        and the total at the end, both nowrap — a nine-digit total can no
                        longer squeeze the name/date line. */}
                    <div className="flex items-center justify-between gap-3">
                      <bdi
                        id={`orders-row-${order.id}`}
                        dir="ltr"
                        className="shrink-0 tabular-nums text-base font-bold text-primary-text [unicode-bidi:isolate]"
                      >
                        #{formatOrderCode(order.id, order.orderNumber, lang)}
                      </bdi>
                      {/* Row money is shell-neutral: brand blue stays on tier-1 only. */}
                      <bdi className="shrink-0 tabular-nums whitespace-nowrap text-base font-bold text-foreground">
                        {formatMoney(order.totalAmount, order.currency, lang)}
                      </bdi>
                    </div>

                    {/* Row 2 — name, date and city own this full-width line: each is an
                        isolated run, and the date never breaks mid-number. */}
                    <p className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground [unicode-bidi:isolate]">
                      <bdi>{order.customerDisplayName ?? t('orders.guestCustomer')}</bdi>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums whitespace-nowrap">
                        {formatDate(order.placedAt, lang)}
                      </span>
                      {order.shippingCity ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <bdi>{order.shippingCity}</bdi>
                        </>
                      ) : null}
                    </p>

                    {/* Row 3 — both status axes at the start edge, the disclosure toggle
                        at the end of the same bottom edge (44 px target). */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 whitespace-nowrap">
                        <OrderStatusBadge status={order.status} />
                        {order.paymentStatus && order.paymentStatus !== 'NotRequired' ? (
                          <PaymentStatusBadge status={order.paymentStatus} />
                        ) : (
                          <span className="text-caption text-muted-foreground">
                            {t('orders.noPrepaymentRequired')}
                          </span>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="shrink-0"
                        onClick={() => setExpandedId(isOpen ? null : order.id)}
                        aria-expanded={isOpen}
                        aria-controls={`orders-detail-${order.id}`}
                        aria-label={t('orders.viewDetails')}
                      >
                        {/* Disclosure flip is vertical and direction-neutral in both scripts. */}
                        <ChevronDown
                          className={cn('size-4', isOpen && 'rotate-180')}
                          aria-hidden="true"
                        />
                      </Button>
                    </div>

                    {order.trackingCode ? (
                      <p className="text-caption flex items-center gap-1 text-primary-text">
                        <Truck className="size-3.5 shrink-0" aria-hidden="true" />
                        <span dir="ltr" className="tabular-nums">
                          {order.trackingCode}
                        </span>
                      </p>
                    ) : null}

                    {/* FR-3: the one-line summary is the collapsed state only — the
                        expanded detail region shows the full, wrapped note. */}
                    {!isOpen && order.note ? (
                      <p className="text-caption line-clamp-1 text-muted-foreground">
                        {order.note}
                      </p>
                    ) : null}

                    {isOpen ? (
                      <div
                        id={`orders-detail-${order.id}`}
                        role="region"
                        aria-labelledby={`orders-row-${order.id}`}
                        className="space-y-3 border-t border-border pt-3"
                      >
                        <OrderDetailRegion
                          tenantKey={tenantKey}
                          orderId={order.id}
                          readOnly={readOnly}
                          onPrint={() => setPrintOrderIds([order.id])}
                        />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>

            {/* W6-2 — the footer is the paginator itself: it renders nothing on a
                single page, so the list ends flush on the last card. */}
            {ordersQuery.data ? (
              <Pagination
                page={toNumber(ordersQuery.data.page, 1)}
                pageSize={toNumber(ordersQuery.data.pageSize, 20)}
                total={toNumber(ordersQuery.data.total, 0)}
                onPageChange={setPage}
              />
            ) : null}
          </>
        )}
      </div>

      {/* v0.3.0-c §3.1–§3.3 — the advanced filter drawer, the bulk-status dialog and
          the print preview are all code-split; this page's chunk carries only their
          triggers. The draft is committed on «اعمال فیلتر», and an inverted date
          range is refused before it can become the server's `400 invalid_date_range`.
          The deep-linked detail dialog above is unchanged. */}
      {deepOrderId ? (
        <ModalDialog
          open
          title={t('orders.viewDetails')}
          onClose={() => {
            setDeepOrderId(null);
            const params = new URLSearchParams(searchParams);
            params.delete('orderId');
            setSearchParams(params, { replace: true });
          }}
        >
          <OrderDetailRegion
            tenantKey={tenantKey}
            orderId={deepOrderId}
            readOnly={readOnly}
            onPrint={() => setPrintOrderIds([deepOrderId])}
          />
        </ModalDialog>
      ) : null}
      <Suspense
        fallback={
          <p role="status" className="sr-only">
            {t('app.loading')}
          </p>
        }
      >
        {filterDraft ? (
          <OrderFilterSheet
            open
            tenantKey={tenantKey}
            shopSlug={activeShop?.slug ?? ''}
            status={filterDraft.status}
            payment={filterDraft.payment}
            advanced={filterDraft.advanced}
            opsEnabled={bulkAtomicEnabled}
            statusOptions={statusOptions}
            paymentOptions={paymentOptions}
            onStatusChange={(next) => {
              const status = ORDER_STATUS_LIST.find((option) => option === next);
              setFilterDraft((current) => (current ? { ...current, status } : current));
            }}
            onPaymentChange={(next) => {
              const payment = PAYMENT_FILTER_ORDER.find((option) => option === next);
              setFilterDraft((current) => (current ? { ...current, payment } : current));
            }}
            onAdvancedChange={(next) =>
              setFilterDraft((current) => (current ? { ...current, advanced: next } : current))
            }
            onClear={() => setFilterDraft(EMPTY_ORDER_FILTERS)}
            onApply={() => {
              if (filterDraft && !isInvertedRange(filterDraft.advanced)) {
                commitFilters(filterDraft);
              }
              setFilterDraft(null);
            }}
            onClose={() => setFilterDraft(null)}
          />
        ) : null}

        {bulkStatusOpen ? (
          <OrderBulkStatusDialog
            open
            tenantKey={tenantKey}
            orderIds={selectedIds}
            atomicEnabled={bulkAtomicEnabled}
            readOnly={readOnly}
            rowVersions={rowVersions}
            onClose={() => setBulkStatusOpen(false)}
            onApplied={(result) => {
              // Keep only the rows the server rejected: a retry is one tap away and
              // nothing that already moved stays selected.
              const rejected = new Set(
                result.results.filter((row) => !row.succeeded).map((row) => row.orderId),
              );
              setSelectedIds((current) => current.filter((id) => rejected.has(id)));
            }}
          />
        ) : null}

        {printOrderIds ? (
          <OrderPrintDialog
            open
            tenantKey={tenantKey}
            orderIds={printOrderIds}
            shopCurrency={activeShop?.currency ?? 'IRT'}
            onClose={() => setPrintOrderIds(null)}
          />
        ) : null}

        {importOpen && importEnabled ? (
          <TrackingImportDialog
            open
            tenantKey={tenantKey}
            readOnly={readOnly}
            onClose={() => setImportOpen(false)}
          />
        ) : null}
      </Suspense>

      {/* §3.2 — the bar only exists while something is selected, and the list above
          already reserves the room it needs. */}
      {selectionMode && selectedIds.length > 0 ? (
        <OrderBulkBar
          selectedCount={selectedIds.length}
          onClearSelection={() => setSelectedIds([])}
          onChangeStatus={() => setBulkStatusOpen(true)}
          onPrint={() => setPrintOrderIds([...selectedIds])}
          allowStatusChange={canManageOrders}
        />
      ) : null}
    </div>
  );
}

/**
 * The expanded-row detail, moved from the deleted `ModalDialog` path. The row
 * header is the region's label, so the former detail header block is gone and
 * its subtotal/shipping rows live in the shipping block.
 */
function OrderDetailRegion({
  tenantKey,
  orderId,
  readOnly = false,
  onPrint,
}: {
  tenantKey: string;
  orderId: string;
  /**
   * v0.8.0 §7.2 — `true` for a member without `orders.manage`. The detail stays
   * fully readable; the receipt decision, the digital-delivery retry and the whole
   * status-transition panel are the only things that disappear.
   */
  readOnly?: boolean;
  /** v0.3.0-c §3.3 — opens the print preview for this one order. */
  onPrint: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);

  const [reason, setReason] = useState('');
  const [carrierName, setCarrierName] = useState('');
  const [trackingCode, setTrackingCode] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [trackingCopied, setTrackingCopied] = useState(false);
  const [transitionError, setTransitionError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'order-detail', orderId],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/orders/{id}', {
        params: { path: { id: orderId } },
      });
      if (error || !data) {
        throw new Error('Failed to load order detail');
      }
      return data;
    },
  });

  // Timeline from its own endpoint; the embedded snapshot covers loading/failure.
  const historyQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'order-history', orderId],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/orders/{id}/history', {
        params: { path: { id: orderId } },
      });
      if (error) {
        throw new Error('Failed to load order history');
      }
      return data;
    },
  });

  // Every order-derived cache slice, tenant-prefixed — one declaration, shared with
  // the dashboard receipt modal (`invalidateOrderCaches`).
  const invalidateOrderData = () => invalidateOrderCaches(queryClient, tenantKey, orderId);

  const transitionMutation = useMutation({
    mutationFn: async (targetStatus: OrderStatusValue) => {
      const current = detailQuery.data;
      // Client-side legality gate (C4-A5): the buttons derive from the same
      // state machine, so this guards a stale row, not a visible control.
      if (!current || !getNextOrderStatuses(current.status).includes(targetStatus)) {
        throw new Error('Illegal status transition');
      }
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/orders/{id}/status', {
        params: { path: { id: orderId } },
        body: {
          status: targetStatus,
          reason: reason.trim() || null,
          rowVersion: toNumber(current.rowVersion),
          carrierName: targetStatus === 'Shipped' ? carrierName.trim() || null : null,
          trackingCode: targetStatus === 'Shipped' ? trackingCode.trim() || null : null,
        },
      });
      if (error || !data) {
        throw error ?? new Error('Status update failed');
      }
      return data;
    },
    onMutate: async (targetStatus) => {
      const detailKey = ['merchant', tenantKey, 'order-detail', orderId] as const;
      const fromStatus = queryClient.getQueryData<OrderDetail>(detailKey)?.status;
      // ADR §6.4 — snapshot first, then patch, and always with a rollback path.
      await queryClient.cancelQueries({ queryKey: ['merchant', tenantKey, 'orders'] });
      const snapshots = [
        ...queryClient.getQueriesData<OrdersPage>({ queryKey: ['merchant', tenantKey, 'orders'] }),
        ...queryClient.getQueriesData<number>({
          queryKey: ['merchant', tenantKey, 'order-count'],
        }),
      ];
      const detailSnapshot = queryClient.getQueryData<OrderDetail>(detailKey);
      for (const [key, value] of snapshots) {
        if (value && typeof value === 'object' && 'items' in value) {
          queryClient.setQueryData(key, {
            ...value,
            items: value.items.map((order) =>
              order.id === orderId ? { ...order, status: targetStatus } : order,
            ),
          });
        }
      }
      if (fromStatus && fromStatus !== targetStatus) {
        bumpCount(queryClient, tenantKey, fromStatus, -1);
        bumpCount(queryClient, tenantKey, targetStatus, 1);
      }
      if (detailSnapshot) {
        queryClient.setQueryData(detailKey, { ...detailSnapshot, status: targetStatus });
      }
      return { snapshots, detailKey, detailSnapshot };
    },
    onSuccess: () => {
      triggerHaptic('success');
      setReason('');
      setCarrierName('');
      setTrackingCode('');
      setConfirmCancel(false);
      setTransitionError(null);
      invalidateOrderData();
    },
    onError: (error, _targetStatus, context) => {
      triggerHaptic('error');
      if (context) {
        for (const [key, value] of context.snapshots) {
          queryClient.setQueryData(key, value);
        }
        if (context.detailSnapshot) {
          queryClient.setQueryData(context.detailKey, context.detailSnapshot);
        }
      }
      // A 409 means the optimistic guess is stale: refetch the server state and
      // reuse the existing conflict message.
      if (extractProblemCode(error) === 'concurrency_conflict') {
        setTransitionError(t('orders.concurrencyConflict'));
        invalidateOrderData();
      } else {
        setTransitionError(problemMessage(error, t));
      }
    },
  });

  const order = detailQuery.data;
  const customerQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'customer-detail', order?.customerId],
    enabled: Boolean(order?.customerId),
    queryFn: async () => {
      if (!order?.customerId) throw new Error('Customer id missing');
      const { data, error } = await apiClient.GET('/api/v1/merchant/customers/{id}', {
        params: { path: { id: order.customerId } },
      });
      if (error || !data) throw new Error('Failed to load customer');
      return data;
    },
  });
  const username = customerQuery.data?.telegramUsername ?? '';
  const normalizedUsername = normalizeTelegramUsername(username);
  const canMessageCustomer = Boolean(normalizedUsername) && isValidOptionalTelegramUsername(normalizedUsername);

  if (detailQuery.isLoading) {
    return <SkeletonGroup variant="row" count={3} />;
  }

  if (detailQuery.isError || !order) {
    return <ErrorState onRetry={() => void detailQuery.refetch()} />;
  }

  const nextStatuses = getNextOrderStatuses(order.status);
  const needsShipping = orderHasDeliveryAddress(order);
  // Carrier/tracking only mean something for a real shipment (§5.2).
  const canMoveToShipped = nextStatuses.includes('Shipped') && needsShipping;
  // §5.2 — «تغییر به تأییدشده» while the buyer's receipt is still under review would
  // contradict «رد فیش», so the confirm transition is held until the payment is
  // resolved. The server still owns the rule; this keeps the UI from offering it.
  const confirmLocked = order.paymentStatus === 'ReceiptSubmitted';
  // Ordinary transitions stay on top; «تغییر به ارسالشده» moves below its own fields
  // and «لغو سفارش» below the reason field.
  const upfrontTargets = nextStatuses.filter(
    (target) => target !== 'Cancelled' && target !== 'Shipped',
  ).map((target) => ({ target, locked: target === 'Confirmed' && confirmLocked }));

  const handleCopyTracking = async () => {
    if (!order.trackingCode) {
      return;
    }
    const ok = await copyTextToClipboard(order.trackingCode);
    if (ok) {
      triggerHaptic('success');
      setTrackingCopied(true);
      window.setTimeout(() => setTrackingCopied(false), 2000);
    }
  };

  const timeline = historyQuery.data ?? order.statusHistory;

  return (
    <div className="space-y-3">
      {/* W7-9 / W7-11 — the shared receipt review panel (bank banner, payment
          status, receipt lightbox, approve / reject) is the same component the
          dashboard «بررسی فیش» modal renders. */}
      <ReceiptReviewPanel tenantKey={tenantKey} orderId={orderId} order={order} readOnly={readOnly} />

      {canMessageCustomer ? (
        <Button type="button" variant="outline" onClick={() => openTelegramLink(buildTelegramChatUrl(normalizedUsername, order.customerId))}>
          {t('orders.chatInTelegram')}
        </Button>
      ) : null}

      {order.note ? (
        <div className="rounded-control border border-border bg-background p-3">
          <p className="text-caption font-medium text-muted-foreground">{t('orders.note')}</p>
          <p data-testid="order-detail-note" className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">{order.note}</p>
        </div>
      ) : null}

      {/* Delivery and the address snapshot. The money breakdown moved to its own card
          below the items (§5.2) — it is not part of «اطلاعات ارسال» and the shipping
          card stopped rendering when an instant order had no address to show. */}
      {order.shippingMethodNameSnapshot || order.shippingAddressSnapshot ? (
        <div className="space-y-2 rounded-control border border-border bg-background p-3">
          <div className="flex items-center gap-2">
            <MapPin className="size-4 text-primary-text" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">{t('orders.shippingInfoTitle')}</h3>
          </div>
          <div className="space-y-1 text-xs">
            {order.shippingMethodNameSnapshot ? (
              <p className="text-foreground">
                <span className="text-muted-foreground">{t('orders.shippingMethodLabel')}: </span>
                <span className="font-medium">{order.shippingMethodNameSnapshot}</span>
              </p>
            ) : null}
            {order.recipientName || order.recipientPhone ? (
              <p className="text-foreground">
                <span className="text-muted-foreground">{t('orders.recipientLabel')}: </span>
                <span>{order.recipientName}</span>
                {order.recipientPhone ? (
                  <span className="tabular-nums ms-2" dir="ltr">
                    {order.recipientPhone}
                  </span>
                ) : null}
              </p>
            ) : null}
            {order.shippingAddressSnapshot ? (
              <p className="text-foreground">
                <span className="text-muted-foreground">{t('orders.addressLabel')}: </span>
                <span>{order.shippingAddressSnapshot}</span>
              </p>
            ) : null}
            {order.shippingPostalCode ? (
              <p className="tabular-nums text-muted-foreground">
                {t('orders.postalCodeLabel')}: <span dir="ltr">{order.shippingPostalCode}</span>
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Shipment tracking */}
      {order.carrierName || order.trackingCode ? (
        <div className="space-y-2 rounded-control border border-success-foreground/30 bg-background p-3">
          <div className="flex items-center gap-2">
            <Truck className="size-4 text-success-foreground" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">{t('orders.trackingTitle')}</h3>
          </div>
          <div className="space-y-1 text-xs">
            {order.carrierName ? (
              <p className="text-foreground">
                <span className="text-muted-foreground">{t('orders.carrierLabel')}: </span>
                <span className="font-semibold">{order.carrierName}</span>
              </p>
            ) : null}
            {order.trackingCode ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="tabular-nums font-bold text-foreground" dir="ltr">
                  {order.trackingCode}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopyTracking()}
                >
                  {trackingCopied ? (
                    <Check className="size-3.5 text-success-foreground" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {trackingCopied ? t('orders.trackingCopied') : t('orders.copyTrackingCode')}
                  </span>
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">{t('orders.itemsTitle')}</h3>
        <div className="divide-y divide-border rounded-control border border-border bg-background">
          {order.items.map((item) => {
            const variantCaption =
              item.variantOptions && item.variantOptions.length > 0
                ? item.variantOptions.map((option) => option.value).join(' / ')
                : (item.variantLabel ?? null);
            return (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 p-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{item.productNameSnapshot}</p>
                  {variantCaption ? (
                    <p className="truncate text-xs text-muted-foreground">
                      {t('storefront.variantLinePrefix', { label: variantCaption })}
                    </p>
                  ) : null}
                  <p className="tabular-nums text-xs text-muted-foreground">
                    {t('orders.quantity', { count: formatNumber(toNumber(item.quantity), lang) })} ×{' '}
                    {formatMoney(item.unitPrice, order.currency, lang)}
                  </p>
                </div>
                <span className="tabular-nums shrink-0 font-semibold text-foreground">
                  {formatMoney(item.lineTotal, order.currency, lang)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* §5.2 — one money summary card with an explicit «مبلغ نهایی» row, instead of
          the two rows that used to hang under «اطلاعات ارسال». */}
      <div
        data-testid="order-money-summary"
        className="space-y-1 rounded-control border border-border bg-background p-3 text-xs"
      >
        <h3 className="mb-1 text-sm font-semibold text-foreground">
          {t('merchant.orders.moneySummary')}
        </h3>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">{t('orders.subtotal')}</span>
          <span className="tabular-nums text-foreground">
            {formatMoney(order.subtotalAmount, order.currency, lang)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">{t('orders.shippingCost')}</span>
          <span className="tabular-nums text-foreground">
            {order.isShippingPayAtDestination
              ? t('orders.payAtDestination')
              : toNumber(order.shippingAmount) === 0
                ? t('orders.shippingFree')
                : formatMoney(order.shippingAmount, order.currency, lang)}
          </span>
        </div>
        {order.couponCode ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{t('orders.coupon')}</span>
            <span className="tabular-nums text-foreground">
              <bdi dir="ltr" className="font-medium [unicode-bidi:isolate]">
                {order.couponCode}
              </bdi>{' '}
              <bdi className="font-medium text-success-foreground">
                −{formatMoney(toNumber(order.couponDiscountAmount), order.currency, lang)}
              </bdi>
            </span>
          </div>
        ) : null}
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border pt-2">
          <span className="font-semibold text-foreground">{t('merchant.orders.finalTotal')}</span>
          <bdi data-testid="order-final-total" className="tabular-nums font-semibold text-foreground">
            {formatMoney(order.totalAmount, order.currency, lang)}
          </bdi>
        </div>
      </div>


      {/* v0.6.0 F2a — the digital-delivery card sits right under the items: it names
          the digital lines, their pool headroom against the ordered quantity, and the
          one action the contract gives the merchant (retry the failed/short rows). */}
      <OrderDigitalCard
        tenantKey={tenantKey}
        orderId={order.id}
        items={order.items.map((item) => ({
          productId: item.productId,
          productNameSnapshot: item.productNameSnapshot,
          quantity: toNumber(item.quantity),
          variantId: item.variantId ?? null,
          variantLabel: item.variantLabel ?? null,
        }))}
        paymentStatus={order.paymentStatus}
        readOnly={readOnly}
      />

      {/* v0.3.0-c §3.3 — invoice / shipping-label for this order. It sits above the
          transition panel so the document actions are reachable without scrolling
          past the status form, and it works for any status. */}
      <Button type="button" variant="outline" className="min-h-11 w-full" onClick={onPrint}>
        {t('orders.print.action')}
      </Button>

      {/* v0.8.0 §7.2 — every control in this panel is a commit (status move,
          carrier/tracking save, cancel). A member without `orders.manage` loses the
          panel whole instead of seeing a wall of buttons the API would refuse. */}
      {readOnly ? null : (
      <div className="space-y-3 rounded-control border border-border bg-background p-3">
        <h3 className="text-sm font-semibold text-foreground">{t('orders.transitionTitle')}</h3>
        {nextStatuses.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('orders.terminalHint')}</p>
        ) : (
          <>
            {confirmCancel ? null : (
              <div className="space-y-2">
                {upfrontTargets.map(({ target, locked }) => (
                  <Button
                    key={target}
                    type="button"
                    size="sm"
                    className="min-h-11 w-full shrink-0"
                    disabled={transitionMutation.isPending || locked}
                    aria-describedby={locked ? 'order-confirm-locked' : undefined}
                    onClick={() => transitionMutation.mutate(target)}
                  >
                    {t('orders.moveTo', { status: t(`orders.statuses.${target}`) })}
                  </Button>
                ))}
                {/* §5.2 — the reason the confirm button is inert while the receipt is
                    pending review, said once instead of left to guesswork. Plain text
                    tied by `aria-describedby`: `role="status"` here would put a second
                    live region on every order card and collide with the transition
                    error banner below. */}
                {confirmLocked ? (
                  <p id="order-confirm-locked" className="text-xs text-muted-foreground">
                    {t('merchant.orders.confirmPaidLocked')}
                  </p>
                ) : null}
              </div>
            )}

            {/* §5.2 — carrier/tracking fields first, then the button that consumes
                them. An instant/digital order has no destination, so the fields are
                not rendered at all: the note explains why the move is still possible. */}
            {nextStatuses.includes('Shipped') && !confirmCancel ? (
              canMoveToShipped ? (
                <div className="space-y-2 rounded-control border border-border p-2.5">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor="order-carrier">{t('orders.carrierLabel')}</Label>
                      <Input
                        id="order-carrier"
                        maxLength={80}
                        value={carrierName}
                        onChange={(e) => setCarrierName(e.target.value)}
                        placeholder={t('orders.carrierPlaceholder')}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="order-tracking">{t('orders.trackingCodeLabel')}</Label>
                      {/* `dir="ltr"` on the input mirrored the Persian placeholder in an
                          RTL page; `[unicode-bidi:plaintext]` lets each run follow its
                          own first strong character, and `text-start` keeps the caret
                          where the label sits. */}
                      <Input
                        id="order-tracking"
                        maxLength={100}
                        value={trackingCode}
                        className="text-start [unicode-bidi:plaintext]"
                        onChange={(e) => setTrackingCode(e.target.value)}
                        placeholder={t('orders.trackingCodePlaceholder')}
                      />
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    className="min-h-11 w-full shrink-0"
                    disabled={transitionMutation.isPending}
                    onClick={() => transitionMutation.mutate('Shipped')}
                  >
                    {t('orders.moveTo', { status: t('orders.statuses.Shipped') })}
                  </Button>
                </div>
              ) : (
                <div className="space-y-2 rounded-control border border-border p-2.5">
                  <p className="text-xs text-muted-foreground">
                    {t('merchant.orders.instantDeliveryNote')}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    className="min-h-11 w-full shrink-0"
                    disabled={transitionMutation.isPending}
                    onClick={() => transitionMutation.mutate('Shipped')}
                  >
                    {t('orders.moveTo', { status: t('orders.statuses.Shipped') })}
                  </Button>
                </div>
              )
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="order-reason">{t('orders.reasonLabel')}</Label>
              <Input
                id="order-reason"
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t('merchant.orders.reasonPlaceholder')}
              />
            </div>

            {/* §5.2 — «لغو سفارش» sits below the reason field it consumes, and the
                destructive confirmation replaces the panel for the two buttons it
                guards instead of stacking above them. */}
            {nextStatuses.includes('Cancelled') ? (
              confirmCancel ? (
                <div className="space-y-2.5 rounded-control border border-destructive/40 bg-destructive/10 p-3">
                  <div className="flex items-start gap-2 text-xs text-destructive">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <p>{t('orders.cancelConfirmWarning')}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      className="min-h-11"
                      disabled={transitionMutation.isPending}
                      onClick={() => transitionMutation.mutate('Cancelled')}
                    >
                      {t('common.confirm')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-11"
                      onClick={() => setConfirmCancel(false)}
                    >
                      {t('common.cancel')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="border-t border-border pt-2">
                  <Button
                    type="button"
                    size="sm"
                    className="min-h-11 w-full shrink-0 text-destructive-soft-foreground"
                    variant="outline"
                    disabled={transitionMutation.isPending}
                    onClick={() => {
                      triggerHaptic('warning');
                      setConfirmCancel(true);
                    }}
                  >
                    {t('storefront.cancelOrderButton')}
                  </Button>
                </div>
              )
            ) : null}
          </>
        )}

        {/* Inline transition failure message (C4-A5): role="status", never an alert. */}
        {transitionError ? (
          <p role="status" className="text-xs text-destructive">
            {transitionError}
          </p>
        ) : null}
      </div>
      )}

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">{t('orders.timelineTitle')}</h3>
        <ol className="space-y-2">
          {timeline.map((entry) => {
            const roleLabel = entry.actorRole
              ? t(`roles.${entry.actorRole}`, { defaultValue: entry.actorRole })
              : null;
            // The API omits null-valued properties, so the creation event arrives
            // with `fromStatus` missing; `== null` covers null and undefined.
            const isCreationEvent = entry.fromStatus == null;
            const noteText = isCreationEvent
              ? t('orders.orderPlacedEvent')
              : entry.reason === 'auto_confirmed'
                ? t('orders.autoConfirmedEvent')
                : entry.reason === 'payment_verified'
                  ? t('orders.paymentVerifiedEvent')
                  : entry.reason === 'payment_expired'
                    ? t('orders.paymentExpiredEvent')
                    : asMerchantProse(entry.reason);

            return (
              <li
                key={entry.id}
                className="rounded-control border border-border bg-background px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <OrderStatusBadge status={entry.toStatus} />
                    {roleLabel ? <span className="text-muted-foreground">({roleLabel})</span> : null}
                  </div>
                  <span className="tabular-nums text-muted-foreground">
                    {formatDateTime(entry.occurredAt, lang)}
                  </span>
                </div>
                {noteText ? <p className="mt-1 text-foreground">{noteText}</p> : null}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
