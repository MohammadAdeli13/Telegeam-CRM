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
  ShoppingBag,
  Truck,
  XCircle,
  ZoomIn,
} from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, extractProblemCode, extractProblemMessage } from '@/shared/api/client';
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
import { Card } from '@/shared/ui/card';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { LightboxImage } from '@/shared/ui/lightbox-image';
import { Pagination } from '@/shared/ui/pagination';
import { PaymentStatusBadge } from '@/shared/ui/payment-badge';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { EmptyState, ErrorState } from '@/shared/ui/state-views';
import { OrderStatusBadge, type OrderStatusValue } from '@/shared/ui/status-badge';
import type { components } from '@/types/api';
import { getNextOrderStatuses, ORDER_STATUS_LIST } from './merchant-state';

type OrderDetail = components['schemas']['OrderDetailDto'];
type OrdersPage = components['schemas']['PagedResultOfOrderSummaryDto'];

/**
 * TASKS.md C4-5..C4-9 (chunk-4 wave C4-B) — merchant orders: status tabs with
 * real counts (six cached `pageSize=1` queries; "All" from the unfiltered list;
 * a failed count shows no number, never a fake zero), rows as `main ol > li`
 * with a 44 px expand button whose region holds the detail grid moved out of the
 * deleted modal path (L2), and optimistic transitions (ADR §6.4: snapshot,
 * patch, rollback, inline `role="status"` failure, 409 refetch). The fulfilment
 * and payment axes stay two separately labelled badges in every row.
 */

/** Payment statuses in the order they are offered as filter chips. */
const PAYMENT_FILTER_ORDER = ['AwaitingReceipt', 'ReceiptSubmitted', 'Verified', 'Rejected'] as const;
type PaymentFilterValue = (typeof PAYMENT_FILTER_ORDER)[number];

async function fetchOrdersPage(query: { page: number; pageSize: number; status?: OrderStatusValue }) {
  const { data, error } = await apiClient.GET('/api/v1/merchant/orders', { params: { query } });
  if (error || !data) {
    throw new Error('Failed to load orders');
  }
  return data;
}

/** Nudges one cached per-status count, only when that count is already real. */
function bumpCount(queryClient: QueryClient, key: readonly unknown[], delta: number) {
  const current = queryClient.getQueryData<number>(key);
  if (typeof current === 'number') {
    queryClient.setQueryData(key, Math.max(0, current + delta));
  }
}

/** One cached per-status total; `enabled` is decided by the caller (C4-A3). */
function useOrderStatusCount(tenantKey: string, status: OrderStatusValue, enabled: boolean) {
  return useQuery({
    queryKey: ['merchant', tenantKey, 'order-count', status] as const,
    queryFn: async () => toNumber((await fetchOrdersPage({ page: 1, pageSize: 1, status })).total),
    enabled,
    staleTime: 60_000,
  });
}

export function MerchantOrdersPage() {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';

  const [statusFilter, setStatusFilter] = useState<OrderStatusValue | undefined>(undefined);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilterValue | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const ordersQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'orders', page, statusFilter ?? 'all'],
    queryFn: () => fetchOrdersPage({ page, pageSize: 20, status: statusFilter }),
  });

  // Six real per-status totals (request §6.2): ordinary `useQuery` calls, in
  // ORDER_STATUS_LIST order. `pageSize=1` keeps each call cheap and a failed
  // one never blocks the list or the other tabs.
  const countEnabled = Boolean(activeShop);
  const countPending = useOrderStatusCount(tenantKey, 'Pending', countEnabled);
  const countConfirmed = useOrderStatusCount(tenantKey, 'Confirmed', countEnabled);
  const countPreparing = useOrderStatusCount(tenantKey, 'Preparing', countEnabled);
  const countShipped = useOrderStatusCount(tenantKey, 'Shipped', countEnabled);
  const countDelivered = useOrderStatusCount(tenantKey, 'Delivered', countEnabled);
  const countCancelled = useOrderStatusCount(tenantKey, 'Cancelled', countEnabled);
  const countQueries = [
    countPending,
    countConfirmed,
    countPreparing,
    countShipped,
    countDelivered,
    countCancelled,
  ];

  // The "All" tab reads the unfiltered list query's own total; while a status
  // tab is active, the last cached unfiltered page answers and a cold cache
  // simply shows no number.
  const unfilteredTotal = queryClient.getQueryData<OrdersPage>(
    ['merchant', tenantKey, 'orders', 1, 'all'],
  )?.total;
  const allTotal = statusFilter
    ? unfilteredTotal !== undefined
      ? toNumber(unfilteredTotal)
      : undefined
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
  const paymentOptions = PAYMENT_FILTER_ORDER.filter((value) =>
    items.some((order) => order.paymentStatus === value),
  ).map((value) => ({ value, label: t(`orders.paymentStatuses.${value}`) }));
  const visibleItems = paymentFilter
    ? items.filter((order) => order.paymentStatus === paymentFilter)
    : items;
  const hasActiveFilter = Boolean(statusFilter || paymentFilter);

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

      {/* Count-bearing status tabs — real tab semantics over the shared filter state. */}
      <div
        role="tablist"
        aria-label={t('orders.filterStatusLabel')}
        className="no-scrollbar flex snap-x gap-1 overflow-x-auto rounded-xl border border-border bg-card p-1"
      >
        {statusTabs.map((tab, index) => {
          const active = tab.key === activeTabKey;
          return (
            <button
              key={tab.key}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => selectTab(tab.key)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={cn(
                'flex min-h-11 shrink-0 cursor-pointer snap-start items-center gap-1.5 rounded-lg px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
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

      {/* Two independent filter axes, each a horizontally snapping chip row (§3.3.5). */}
      <div className="space-y-2">
        <FilterChips<OrderStatusValue>
          mode="single"
          ariaLabel={t('orders.filterStatusLabel')}
          options={ORDER_STATUS_LIST.map((status) => ({
            value: status,
            label: t(`orders.statuses.${status}`),
          }))}
          selected={statusFilter ? [statusFilter] : []}
          onClear={() => {
            if (statusFilter) {
              setStatusFilter(undefined);
              setPage(1);
            }
          }}
          onToggle={(value) => {
            if (value !== statusFilter) {
              setStatusFilter(value);
              setPage(1);
            }
          }}
        />

        {/* FilterChips renders null for an empty option set, so no wrapper is needed. */}
        <FilterChips<PaymentFilterValue>
          mode="single"
          ariaLabel={t('orders.filterPaymentLabel')}
          options={paymentOptions}
          selected={paymentFilter ? [paymentFilter] : []}
          onClear={() => {
            if (paymentFilter) {
              setPaymentFilter(undefined);
            }
          }}
          onToggle={(value) => {
            if (value !== paymentFilter) {
              setPaymentFilter(value);
            }
          }}
        />

        {paymentFilter ? (
          <p className="text-caption text-muted-foreground">
            {t('orders.paymentFilterScopeHint')}
          </p>
        ) : null}
      </div>

      <div role="tabpanel" aria-label={t('orders.filterStatusLabel')} className="space-y-3">
        {ordersQuery.isLoading ? (
          <SkeletonGroup variant="row" count={4} />
        ) : ordersQuery.isError ? (
          <ErrorState onRetry={() => void ordersQuery.refetch()} />
        ) : !ordersQuery.data || visibleItems.length === 0 ? (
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
          <Card className="overflow-hidden p-0">
            <ol className="divide-y divide-border">
              {visibleItems.map((order) => {
                const isOpen = expandedId === order.id;
                return (
                  <li key={order.id} className="space-y-3 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <p
                          id={`orders-row-${order.id}`}
                          className="tabular-nums text-sm font-bold text-primary"
                        >
                          #{formatOrderCode(order.id, order.orderNumber, lang)}
                        </p>
                        <p className="text-caption tabular-nums text-muted-foreground">
                          {order.customerDisplayName ?? t('orders.guestCustomer')} ·{' '}
                          {formatDate(order.placedAt, lang)}
                          {order.shippingCity ? ` · ${order.shippingCity}` : ''}
                        </p>
                      </div>
                      {/* Row money is shell-neutral: brand blue stays on tier-1 only. */}
                      <span className="tabular-nums shrink-0 text-sm font-bold text-foreground">
                        {formatMoney(order.totalAmount, order.currency, lang)}
                      </span>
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

                    {/* Fulfilment axis and payment axis, each with its own label. */}
                    <div className="grid grid-cols-2 gap-3 border-t border-border pt-2.5">
                      <div className="min-w-0 space-y-1">
                        <p className="text-caption text-muted-foreground">
                          {t('orders.processingStatusColumn')}
                        </p>
                        <OrderStatusBadge status={order.status} />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <p className="text-caption text-muted-foreground">
                          {t('orders.paymentStatusColumn')}
                        </p>
                        {order.paymentStatus && order.paymentStatus !== 'NotRequired' ? (
                          <PaymentStatusBadge status={order.paymentStatus} />
                        ) : (
                          <span className="text-caption text-muted-foreground">
                            {t('orders.noPrepaymentRequired')}
                          </span>
                        )}
                      </div>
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
                        className="space-y-3 border-t border-border p-3"
                      >
                        <OrderDetailRegion tenantKey={tenantKey} orderId={order.id} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>

            {ordersQuery.data ? (
              <div className="border-t border-border px-3 py-2">
                <Pagination
                  page={toNumber(ordersQuery.data.page, 1)}
                  pageSize={toNumber(ordersQuery.data.pageSize, 20)}
                  total={toNumber(ordersQuery.data.total, 0)}
                  onPageChange={setPage}
                />
              </div>
            ) : null}
          </Card>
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
        bumpCount(queryClient, ['merchant', tenantKey, 'order-count', fromStatus], -1);
        bumpCount(queryClient, ['merchant', tenantKey, 'order-count', targetStatus], 1);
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
        setTransitionError(extractProblemMessage(error, t('app.errorGeneric')));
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
      setPaymentError(extractProblemMessage(err, t('app.errorGeneric')));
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
          className="space-y-2 rounded-lg border border-warning-foreground/40 bg-warning-soft p-3 text-warning-foreground"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="text-caption font-semibold">{t('orders.fakeReceiptWarning')}</p>
          </div>
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <div className="min-w-0 space-y-0.5">
              <dt>{t('orders.bankVerificationAmountLabel')}</dt>
              <dd className="tabular-nums text-sm font-bold text-foreground">
                {formatMoney(order.totalAmount, order.currency, lang)}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt>{t('orders.bankVerificationOrderRefLabel')}</dt>
              <dd className="tabular-nums text-sm font-bold text-foreground">#{orderCode}</dd>
            </div>
            {order.receiptSubmittedAt ? (
              <div className="col-span-2 min-w-0 space-y-0.5">
                <dt>{t('orders.receiptSubmittedAtLabel')}</dt>
                <dd className="tabular-nums font-semibold text-foreground">
                  {formatDateTime(order.receiptSubmittedAt, lang)}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}

      {order.note ? (
        <div className="rounded-lg border border-border bg-background p-3">
          <p className="text-caption font-medium text-muted-foreground">{t('orders.note')}</p>
          <p className="mt-1 text-sm text-foreground">{order.note}</p>
        </div>
      ) : null}

      {/* Card-to-Card receipt review: the thumbnail opens the full-screen lightbox. */}
      {order.paymentMethod === 'CardToCard' ? (
        <div className="space-y-3 rounded-lg border border-primary/30 bg-background p-3">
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
                className="block min-h-11 w-full cursor-pointer overflow-hidden rounded-lg border border-input bg-muted"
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
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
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
        <div className="space-y-2 rounded-lg border border-border bg-background p-3">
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
        <div className="space-y-2 rounded-lg border border-success-foreground/30 bg-background p-3">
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
        <div className="divide-y divide-border rounded-lg border border-border bg-background">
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

      <div className="space-y-3 rounded-lg border border-border bg-background p-3">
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
              <div className="space-y-2.5 rounded-lg border border-destructive/40 bg-destructive/10 p-3">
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
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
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
