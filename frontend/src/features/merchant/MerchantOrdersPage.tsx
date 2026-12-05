import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  CreditCard,
  MapPin,
  RefreshCw,
  Search,
  ShoppingBag,
  Truck,
  X,
  XCircle,
  ZoomIn,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, extractProblemCode, problemMessage } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatOrderCode,
  toNumber,
} from '@/shared/lib/format';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { LightboxImage } from '@/shared/ui/lightbox-image';
import { Pagination } from '@/shared/ui/pagination';
import { PaymentStatusBadge } from '@/shared/ui/payment-badge';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { EmptyState, ErrorState } from '@/shared/ui/state-views';
import { OrderStatusBadge, type OrderStatusValue } from '@/shared/ui/status-badge';
import type { components, operations } from '@/types/api';
import { getNextOrderStatuses, ORDER_STATUS_LIST } from './merchant-state';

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
 * trailing divider, W6-2): `#code` (LTR-isolated) and the total (a `<bdi>` run)
 * bracket the top row, the name/date/city line isolates each fragment so a Latin
 * name can never reorder the Persian date, and the two status axes sit on one
 * compact badge row without repeating the column headings. The paginator is the
 * only footer and renders nothing when a single page holds every order.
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

type OrdersFilters = {
  status?: OrderStatusValue;
  payment?: PaymentFilterValue;
  search: string;
};

/**
 * One `GET /merchant/orders` query, filters composed exactly as the backend
 * expects. Empty axes are omitted (an empty `paymentStatus` string would parse
 * to nothing server-side and answer 400), so a plain unfiltered list is still
 * byte-for-byte the pre-W6-6 request.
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

/** One cached per-status total; `enabled` is decided by the caller (C4-A3). */
function useOrderStatusCount(
  tenantKey: string,
  status: OrderStatusValue,
  enabled: boolean,
  payment?: PaymentFilterValue,
  search = '',
) {
  const scope = search.trim();
  return useQuery({
    queryKey: ['merchant', tenantKey, 'order-count', status, payment ?? 'any', scope] as const,
    queryFn: async () => toNumber((await fetchOrdersPage(1, 1, { status, payment, search: scope })).total),
    enabled,
    staleTime: 60_000,
  });
}

export function MerchantOrdersPage() {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  const lang = normalizeLanguage(i18n.language);
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';

  const [statusFilter, setStatusFilter] = useState<OrderStatusValue | undefined>(undefined);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilterValue | undefined>(undefined);
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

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
    ],
    queryFn: () => fetchOrdersPage(page, 20, activeFilters),
  });

  // Six real per-status totals (request §6.2): ordinary `useQuery` calls, in
  // ORDER_STATUS_LIST order. `pageSize=1` keeps each call cheap and a failed
  // one never blocks the list or the other tabs. They carry the same `q` /
  // `paymentStatus` scope as the list, so a count never describes a different
  // result set than the rows under it.
  const countEnabled = Boolean(activeShop);
  const countPending = useOrderStatusCount(tenantKey, 'Pending', countEnabled, paymentFilter, searchTerm);
  const countConfirmed = useOrderStatusCount(tenantKey, 'Confirmed', countEnabled, paymentFilter, searchTerm);
  const countPreparing = useOrderStatusCount(tenantKey, 'Preparing', countEnabled, paymentFilter, searchTerm);
  const countShipped = useOrderStatusCount(tenantKey, 'Shipped', countEnabled, paymentFilter, searchTerm);
  const countDelivered = useOrderStatusCount(tenantKey, 'Delivered', countEnabled, paymentFilter, searchTerm);
  const countCancelled = useOrderStatusCount(tenantKey, 'Cancelled', countEnabled, paymentFilter, searchTerm);
  const countQueries = [
    countPending,
    countConfirmed,
    countPreparing,
    countShipped,
    countDelivered,
    countCancelled,
  ];

  // The "All" tab is the server total of the same `q`/`paymentStatus` scope with
  // no status filter: while the unfiltered list itself is on screen its own
  // total answers, and a status tab asks for that one unfiltered total (one
  // cheap `pageSize=1` request) instead of reading a possibly-cold cache.
  const allTotalQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'order-total', paymentFilter ?? 'any', searchTerm.trim()],
    queryFn: async () =>
      toNumber((await fetchOrdersPage(1, 1, { payment: paymentFilter, search: searchTerm })).total),
    enabled: countEnabled && statusFilter !== undefined,
    staleTime: 60_000,
  });
  const allTotal = statusFilter
    ? allTotalQuery.data
    : ordersQuery.data
      ? toNumber(ordersQuery.data.total)
      : undefined;

  const statusTabs = [
    { key: 'all' as const, label: t('common.all'), count: allTotal },
    ...ORDER_STATUS_LIST.map((status, index) => ({
      key: status,
      label: t(`orders.statuses.${status}`),
      count: countQueries[index]?.isError ? undefined : countQueries[index]?.data,
    })),
  ];

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeTabKey: 'all' | OrderStatusValue = statusFilter ?? 'all';

  const selectTab = (key: 'all' | OrderStatusValue) => {
    if (key === activeTabKey) {
      return;
    }
    triggerHaptic('selection');
    setStatusFilter(key === 'all' ? undefined : key);
    setPage(1);
  };

  // ARIA tabs pattern: roving tabIndex, direction-aware arrows with automatic
  // activation (in RTL, ArrowLeft is "forward"); Home/End are optional and omitted.
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const rtl = getDirection(lang) === 'rtl';
    const forwardKey = rtl ? 'ArrowLeft' : 'ArrowRight';
    const backwardKey = rtl ? 'ArrowRight' : 'ArrowLeft';
    let target: number | null = null;
    if (event.key === forwardKey) {
      target = (index + 1) % statusTabs.length;
    } else if (event.key === backwardKey) {
      target = (index - 1 + statusTabs.length) % statusTabs.length;
    }
    if (target === null) {
      return;
    }
    event.preventDefault();
    const tab = statusTabs[target];
    if (!tab) {
      return;
    }
    tabRefs.current[target]?.focus();
    selectTab(tab.key);
  };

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
  // The payment axis is server-side now, so the chip set is the fixed enum in
  // its reading order — never "only the values visible on this page".
  const paymentOptions = PAYMENT_FILTER_ORDER.map((value) => ({
    value,
    label: t(`orders.paymentStatuses.${value}`),
  }));
  const hasActiveFilter = Boolean(statusFilter || paymentFilter || searchTerm.trim());

  return (
    <div className="space-y-4">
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

      {/* W6-6 — server-backed search. `dir="auto"` follows the typed script, the
          clear button is 44 px and only exists when there is something to
          clear, and `ps-9`/`pe-11` keep the glyph and the ✕ off the text. */}
      <div className="relative">
        <Search
          className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          dir="auto"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder={t('orders.searchPlaceholder')}
          aria-label={t('common.search')}
          className="ps-9 pe-11"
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

      {/* Count-bearing status tabs — real tab semantics over the shared filter state. */}
      <div
        role="tablist"
        aria-label={t('orders.filterStatusLabel')}
        className="no-scrollbar flex snap-x gap-1 overflow-x-auto rounded-control border border-border bg-card p-1"
      >
        {statusTabs.map((tab, index) => {
          const active = tab.key === activeTabKey;
          return (
            <button
              key={tab.key}
              id={`orders-tab-${tab.key}`}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls="orders-status-panel"
              tabIndex={active ? 0 : -1}
              onClick={() => selectTab(tab.key)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={cn(
                'flex min-h-11 shrink-0 cursor-pointer snap-start items-center gap-1.5 rounded-control px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                active
                  ? 'bg-primary-soft font-semibold text-primary-soft-foreground'
                  : 'font-medium text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <span className="tabular-nums">
                {tab.label}
                {tab.count !== undefined ? ` ${formatNumber(tab.count, lang)}` : ''}
              </span>
            </button>
          );
        })}
      </div>

      {/* The count-bearing status tabs are the ONLY status control (D-C5-1). The
          payment axis is independent, so it keeps its own chip row; the obsolete
          «this page only» hint is gone with the shortened payment labels. */}
      <FilterChips<PaymentFilterValue>
        mode="single"
        ariaLabel={t('orders.filterPaymentLabel')}
        options={paymentOptions}
        selected={paymentFilter ? [paymentFilter] : []}
        onClear={() => {
          if (paymentFilter) {
            setPaymentFilter(undefined);
            setPage(1);
          }
        }}
        onToggle={(value) => {
          if (value !== paymentFilter) {
            setPaymentFilter(value);
            setPage(1);
          }
        }}
      />

      <div
        id="orders-status-panel"
        role="tabpanel"
        aria-labelledby={`orders-tab-${activeTabKey}`}
        className="space-y-3"
      >
        {ordersQuery.isLoading ? (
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
            <ol className="space-y-3">
              {items.map((order) => {
                const isOpen = expandedId === order.id;
                return (
                  <li
                    key={order.id}
                    className="space-y-3 rounded-control border border-border bg-card p-3"
                  >
                    {/* W6-5 — the code and the money anchor the row's two ends; the
                        `#` code is an LTR run so the glyph never drifts to the wrong
                        edge, the total is a `<bdi>` so the unit keeps its own order. */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p
                          id={`orders-row-${order.id}`}
                          dir="ltr"
                          className="tabular-nums text-base font-bold text-primary [unicode-bidi:isolate]"
                        >
                          #{formatOrderCode(order.id, order.orderNumber, lang)}
                        </p>
                        {/* Name, date and city are isolated runs: a Latin name can never
                            drag the Persian date apart, and the date never breaks
                            mid-number (`whitespace-nowrap`). */}
                        <p className="text-caption text-muted-foreground [unicode-bidi:isolate]">
                          <bdi>{order.customerDisplayName ?? t('orders.guestCustomer')}</bdi>
                          <span aria-hidden="true"> · </span>
                          <span className="tabular-nums whitespace-nowrap">
                            {formatDate(order.placedAt, lang)}
                          </span>
                          {order.shippingCity ? (
                            <>
                              <span aria-hidden="true"> · </span>
                              <bdi>{order.shippingCity}</bdi>
                            </>
                          ) : null}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {/* Row money is shell-neutral: brand blue stays on tier-1 only. */}
                        <bdi className="tabular-nums whitespace-nowrap text-base font-bold text-foreground">
                          {formatMoney(order.totalAmount, order.currency, lang)}
                        </bdi>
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
                    </div>

                    {/* Fulfilment axis and payment axis as two compact single-line
                        badges — the tabs above the list carry the headings, so the row
                        repeats neither label. */}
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

                    {order.trackingCode ? (
                      <p className="text-caption flex items-center gap-1 text-primary">
                        <Truck className="size-3.5 shrink-0" aria-hidden="true" />
                        <span dir="ltr" className="tabular-nums">
                          {order.trackingCode}
                        </span>
                      </p>
                    ) : null}

                    {order.note ? (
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
                        <OrderDetailRegion tenantKey={tenantKey} orderId={order.id} />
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
    </div>
  );
}

/**
 * The expanded-row detail, moved from the deleted `ModalDialog` path. The row
 * header is the region's label, so the former detail header block is gone and
 * its subtotal/shipping rows live in the shipping block.
 */
function OrderDetailRegion({ tenantKey, orderId }: { tenantKey: string; orderId: string }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);

  const [reason, setReason] = useState('');
  const [carrierName, setCarrierName] = useState('');
  const [trackingCode, setTrackingCode] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [trackingCopied, setTrackingCopied] = useState(false);
  const [transitionError, setTransitionError] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);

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

  // Every order-derived cache slice, tenant-prefixed. Inactive entries (the
  // dashboard surfaces) are only marked stale, so this stays request-cheap.
  const invalidateOrderData = () => {
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'order-detail', orderId] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'order-history', orderId] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'orders'] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'order-count'] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'order-total'] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'kpi-pending-orders'] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'recent-orders'] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
  };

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

  const paymentDecisionMutation = useMutation({
    mutationFn: async (approve: boolean) => {
      const { data, error } = await apiClient.POST(
        '/api/v1/merchant/orders/{id}/payment-decision',
        {
          params: { path: { id: orderId } },
          body: {
            approve,
            reason: approve ? null : rejectReason.trim() || null,
          },
        },
      );
      if (error || !data) {
        throw error ?? new Error('Payment decision failed');
      }
      return data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      setRejectReason('');
      setPaymentError(null);
      invalidateOrderData();
    },
    onError: (err) => {
      triggerHaptic('error');
      setPaymentError(problemMessage(err, t));
    },
  });

  const order = detailQuery.data;

  if (detailQuery.isLoading) {
    return <SkeletonGroup variant="row" count={3} />;
  }

  if (detailQuery.isError || !order) {
    return <ErrorState onRetry={() => void detailQuery.refetch()} />;
  }

  const nextStatuses = getNextOrderStatuses(order.status);
  const canMoveToShipped = nextStatuses.includes('Shipped');
  const orderCode = formatOrderCode(order.id, order.orderNumber, lang);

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

  // Card-to-card receipt that the merchant still has to check against the bank.
  const awaitingBankReview =
    order.paymentMethod === 'CardToCard' && order.paymentStatus === 'ReceiptSubmitted';
  const receiptImages = order.receiptUrl
    ? [{ src: order.receiptUrl, alt: t('orders.receiptImageAlt') }]
    : [];
  const timeline = historyQuery.data ?? order.statusHistory;

  return (
    <div className="space-y-3">
      {/* Bank-verification banner: the merchant must match this amount in the bank. */}
      {awaitingBankReview ? (
        <div
          role="status"
          className="space-y-2 rounded-control border border-warning-foreground/40 bg-warning-soft p-3 text-warning-foreground"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="text-caption font-semibold">{t('orders.fakeReceiptWarning')}</p>
          </div>
          {/* W6-5 — two balanced columns plus one full-width timestamp: each value
              is its own isolated run, so no label has to wrap to a second line. */}
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <div className="min-w-0 space-y-0.5">
              <dt className="whitespace-nowrap">{t('orders.bankVerificationAmountLabel')}</dt>
              <dd className="text-sm font-bold text-foreground">
                <bdi className="tabular-nums">
                  {formatMoney(order.totalAmount, order.currency, lang)}
                </bdi>
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="whitespace-nowrap">{t('orders.bankVerificationOrderRefLabel')}</dt>
              <dd
                dir="ltr"
                className="tabular-nums text-sm font-bold text-foreground [unicode-bidi:isolate]"
              >
                #{orderCode}
              </dd>
            </div>
            {order.receiptSubmittedAt ? (
              <div className="col-span-2 min-w-0 space-y-0.5">
                <dt className="whitespace-nowrap">{t('orders.receiptSubmittedAtLabel')}</dt>
                <dd className="tabular-nums whitespace-nowrap font-semibold text-foreground">
                  {formatDateTime(order.receiptSubmittedAt, lang)}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}

      {order.note ? (
        <div className="rounded-control border border-border bg-background p-3">
          <p className="text-caption font-medium text-muted-foreground">{t('orders.note')}</p>
          <p className="mt-1 text-sm text-foreground">{order.note}</p>
        </div>
      ) : null}

      {/* Card-to-Card receipt review: the thumbnail opens the full-screen lightbox. */}
      {order.paymentMethod === 'CardToCard' ? (
        <div className="space-y-3 rounded-control border border-primary/30 bg-background p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CreditCard className="size-4 text-primary" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-foreground">
                {t('orders.paymentTitle')} ({t('orders.paymentMethods.CardToCard')})
              </h3>
            </div>
            <PaymentStatusBadge status={order.paymentStatus} />
          </div>

          {order.receiptUrl ? (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('selection');
                  setReceiptOpen(true);
                }}
                aria-label={t('orders.zoomReceipt')}
                className="block min-h-11 w-full cursor-pointer overflow-hidden rounded-control border border-input bg-muted"
              >
                <img
                  src={order.receiptUrl}
                  alt={t('orders.receiptImageAlt')}
                  className="max-h-64 w-full object-contain"
                />
              </button>
              <p className="text-caption flex items-center gap-1.5 text-muted-foreground">
                <ZoomIn className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t('orders.tapToZoomReceipt')}</span>
              </p>
            </div>
          ) : null}

          {order.paymentStatus === 'Rejected' && order.paymentRejectionReason ? (
            <p className="rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <strong>{t('orders.rejectionReasonTitle')}:</strong> {order.paymentRejectionReason}
            </p>
          ) : null}

          {order.status === 'Pending' && order.paymentStatus === 'ReceiptSubmitted' ? (
            <div className="space-y-3 border-t border-border pt-3">
              <div className="space-y-1">
                <Label htmlFor="payment-reject-reason">{t('orders.rejectReasonLabel')}</Label>
                <Input
                  id="payment-reject-reason"
                  maxLength={500}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder={t('orders.rejectReasonPlaceholder')}
                />
              </div>

              {paymentError ? (
                <p role="status" className="text-xs text-destructive">
                  {paymentError}
                </p>
              ) : null}

              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={paymentDecisionMutation.isPending}
                  onClick={() => paymentDecisionMutation.mutate(true)}
                >
                  <CheckCircle2 className="size-4" aria-hidden="true" />
                  <span>
                    {paymentDecisionMutation.isPending
                      ? t('orders.paymentDecisionBusy')
                      : t('orders.approvePayment')}
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={paymentDecisionMutation.isPending}
                  onClick={() => paymentDecisionMutation.mutate(false)}
                >
                  <XCircle className="size-4" aria-hidden="true" />
                  <span>{t('orders.rejectPayment')}</span>
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Delivery, address snapshot and the cost breakdown it was priced with. */}
      {order.shippingMethodNameSnapshot || order.shippingAddressSnapshot ? (
        <div className="space-y-2 rounded-control border border-border bg-background p-3">
          <div className="flex items-center gap-2">
            <MapPin className="size-4 text-primary" aria-hidden="true" />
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
          {order.shippingMethodNameSnapshot ? (
            <div className="space-y-1 border-t border-border pt-2 text-xs">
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
            </div>
          ) : null}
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
          {order.items.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-3 p-3 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium text-foreground">{item.productNameSnapshot}</p>
                <p className="tabular-nums text-xs text-muted-foreground">
                  {t('orders.quantity', { count: formatNumber(toNumber(item.quantity), lang) })} ×{' '}
                  {formatMoney(item.unitPrice, order.currency, lang)}
                </p>
              </div>
              <span className="tabular-nums shrink-0 font-semibold text-foreground">
                {formatMoney(item.lineTotal, order.currency, lang)}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-3 rounded-control border border-border bg-background p-3">
        <h3 className="text-sm font-semibold text-foreground">{t('orders.transitionTitle')}</h3>
        {nextStatuses.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('orders.terminalHint')}</p>
        ) : (
          <>
            {canMoveToShipped ? (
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
                  <Input
                    id="order-tracking"
                    dir="ltr"
                    maxLength={100}
                    value={trackingCode}
                    onChange={(e) => setTrackingCode(e.target.value)}
                    placeholder={t('orders.trackingCodePlaceholder')}
                  />
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="order-reason">{t('orders.reasonLabel')}</Label>
              <Input
                id="order-reason"
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t('orders.reasonPlaceholder')}
              />
            </div>

            {confirmCancel ? (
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
                    disabled={transitionMutation.isPending}
                    onClick={() => transitionMutation.mutate('Cancelled')}
                  >
                    {t('common.confirm')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setConfirmCancel(false)}
                  >
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {nextStatuses.map((target) => {
                  const isCancel = target === 'Cancelled';
                  return (
                    <Button
                      key={target}
                      type="button"
                      size="sm"
                      variant={isCancel ? 'destructive' : 'default'}
                      disabled={transitionMutation.isPending}
                      onClick={() => {
                        if (isCancel) {
                          triggerHaptic('warning');
                          setConfirmCancel(true);
                        } else {
                          transitionMutation.mutate(target);
                        }
                      }}
                    >
                      {t('orders.moveTo', { status: t(`orders.statuses.${target}`) })}
                    </Button>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* Inline transition failure message (C4-A5): role="status", never an alert. */}
        {transitionError ? (
          <p role="status" className="text-xs text-destructive">
            {transitionError}
          </p>
        ) : null}
      </div>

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
                    : entry.reason && entry.reason !== 'Order placed.'
                      ? entry.reason
                      : null;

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
                    {formatDate(entry.occurredAt, lang)}
                  </span>
                </div>
                {noteText ? <p className="mt-1 text-foreground">{noteText}</p> : null}
              </li>
            );
          })}
        </ol>
      </div>

      <LightboxImage
        open={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        images={receiptImages}
        title={t('orders.receiptImageAlt')}
      />
    </div>
  );
}
