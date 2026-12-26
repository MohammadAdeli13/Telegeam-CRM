import { useQuery } from '@tanstack/react-query';
import {
  Check,
  ChevronRight,
  Clock,
  Copy,
  Package,
  QrCode,
  Send,
  ShoppingBag,
  Store,
  Users,
} from '@/shared/ui/icons';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import '@/shared/lib/i18n-v070-merchant-a';
import { useAuth } from '@/features/auth/auth-context';
import { usePermissions } from '@/features/auth/permissions';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import {
  formatDate,
  formatNumber,
  formatOrderCode,
  formatOrderMoney,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import {
  canShareMessage,
  copyTextToClipboard,
  sharePreparedMessage,
  shareProduct,
  triggerHaptic,
} from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { ModalDialog } from '@/shared/ui/dialog';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { EmptyState, ErrorState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';
import { ReceiptReviewPanel } from './ReceiptReviewPanel';
import { ShopShareDialog } from './ShopShareDialog';

type OrderSummary = components['schemas']['OrderSummaryDto'];

/**
 * ADR-0004 §3.3.2 / TASKS.md row 3.8 / chunk-4 ADR §6.1 — merchant dashboard.
 *
 * One reading order: header, KPI grid (2-up base, 4-up only at `lg`), the work that
 * is actually waiting ("نیازمند اقدام فوری"), then recent orders and the one link
 * the shop cannot run without. Query-identical (chunk-4 lever L4): the grid still
 * reads the existing list totals and the urgent block still inspects the one cached
 * `Pending` page — no new endpoint, no new query, and the five data-less reference
 * blocks (sales-target ring, chart, promo, growth map, per-product deltas) stay
 * unbuilt instead of being faked. The shop link is always composed locally through
 * `buildOpenInTelegramUrl`; the shop address itself is never rendered as chrome.
 */

const URGENT_ROWS_PER_GROUP = 3;
/** How many newest `Pending` orders the urgent block may inspect (one existing call). */
const URGENT_SCAN_SIZE = 10;

/**
 * Wave 10 A-1 — ONE row grid for every order list on this page: «نیازمند اقدام
 * فوری» and «آخرین سفارش‌ها» share the same two columns, so a nine-digit total
 * and a long customer name wrap identically in both lists at 375 px.
 *
 * `start` column (physical right in RTL): line 1 = `#orderNumber` + payment pill,
 * line 2 = customer name · date (· city) as isolated `<bdi>` runs.
 * `end` column (physical left): the amount on line 1 and — in the urgent block
 * only — the compact action directly under it, end-aligned. The grid is defined
 * once so the two lists cannot drift apart again.
 */
const ORDER_ROW_CLASS =
  'grid min-h-14 w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-2 py-2.5 text-start transition-colors hover:opacity-85';

/** Wave 10 B-3 — `• وضعیت`: the badge primitives' soft variants plus a leading dot. */
const PAYMENT_PILL_VARIANT = {
  AwaitingReceipt: 'warning',
  // §5.4.1 — a receipt waiting for review is the merchant's queue, not a settled
  // payment: it sits in the amber family with the card that carries it, never in the
  // success green that means "verified" one row below.
  ReceiptSubmitted: 'warning',
  Verified: 'success',
  Rejected: 'destructive',
} as const;

type PayablePaymentStatus = keyof typeof PAYMENT_PILL_VARIANT;

function isPayablePaymentStatus(status: string | null | undefined): status is PayablePaymentStatus {
  return status !== null && status !== undefined && status in PAYMENT_PILL_VARIANT;
}

function PaymentPill({ status }: { status?: string | null }) {
  const { t } = useTranslation();
  if (!isPayablePaymentStatus(status)) {
    return null;
  }
  return (
    <Badge variant={PAYMENT_PILL_VARIANT[status]} className="shrink-0 whitespace-nowrap">
      <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      <span>{t(`orders.paymentStatuses.${status}`)}</span>
    </Badge>
  );
}

export function MerchantDashboardPage() {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  const { can } = usePermissions();
  const lang = normalizeLanguage(i18n.language);

  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';

  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [sharePending, setSharePending] = useState(false);
  /** W5.1 — the shop QR sheet. */
  const [qrOpen, setQrOpen] = useState(false);
  // W7-11 — the receipt under review, rendered in a dashboard-local modal.
  const [reviewOrderId, setReviewOrderId] = useState<string | null>(null);
  const resetTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
    },
    [],
  );

  const productsSummary = useQuery({
    queryKey: ['merchant', tenantKey, 'kpi-products'],
    enabled: Boolean(activeShop),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/products', {
        params: { query: { page: 1, pageSize: 1 } },
      });
      if (error || !data) {
        throw new Error('Failed to load products count');
      }
      return data;
    },
  });

  const pendingOrdersSummary = useQuery({
    queryKey: ['merchant', tenantKey, 'kpi-pending-orders'],
    enabled: Boolean(activeShop),
    queryFn: async () => {
      // Same endpoint and payload the dashboard already used; the page size is
      // widened from 1 to URGENT_SCAN_SIZE so the urgent block can list rows
      // instead of guessing from a single summary item.
      const { data, error } = await apiClient.GET('/api/v1/merchant/orders', {
        params: { query: { page: 1, pageSize: URGENT_SCAN_SIZE, status: 'Pending' } },
      });
      if (error || !data) {
        throw new Error('Failed to load pending orders');
      }
      return data;
    },
  });

  const recentOrdersQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'recent-orders'],
    enabled: Boolean(activeShop),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/orders', {
        params: { query: { page: 1, pageSize: 5 } },
      });
      if (error || !data) {
        throw new Error('Failed to load recent orders');
      }
      return data;
    },
  });

  const customersSummary = useQuery({
    queryKey: ['merchant', tenantKey, 'kpi-customers'],
    enabled: Boolean(activeShop),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/customers', {
        params: { query: { page: 1, pageSize: 1 } },
      });
      if (error || !data) {
        throw new Error('Failed to load customers count');
      }
      return data;
    },
  });

  const shopLink = activeShop?.miniAppUrl ?? '';
  const previewPath = activeShop ? `/s/${activeShop.slug}` : '';
  const shopCurrency = activeShop?.currency ?? 'IRT';

  const scheduleCopyReset = (delay: number) => {
    if (resetTimer.current !== null) {
      window.clearTimeout(resetTimer.current);
    }
    resetTimer.current = window.setTimeout(() => {
      resetTimer.current = null;
      setCopyState('idle');
    }, delay);
  };

  const handleCopyLink = async () => {
    if (!shopLink) {
      return;
    }
    const ok = await copyTextToClipboard(shopLink);
    if (ok) {
      triggerHaptic('success');
      setCopyState('copied');
      scheduleCopyReset(2200);
    } else {
      triggerHaptic('error');
      setCopyState('failed');
      scheduleCopyReset(3500);
    }
  };

  const handleShare = async () => {
    if (!shopLink || !activeShop || sharePending) {
      return;
    }
    triggerHaptic('light');

    // Outside Telegram, or on a client without `shareMessage`/Bot API 8.0, the
    // legacy t.me share sheet runs unchanged.
    if (!canShareMessage()) {
      shareProduct(shopLink, activeShop.name);
      return;
    }

    // D-W2-3/D-W2-4 — Bearer-authenticated single-use prepared message, then the
    // native sheet. Any failure (no session, 4xx/5xx, thrown) silently falls
    // back to the t.me path; there is no error toast.
    setSharePending(true);
    try {
      const { data, error } = await apiClient.POST('/api/v1/telegram/prepared-share', {
        body: { kind: 'shop', shopSlug: activeShop.slug },
      });
      if (error || !data?.preparedMessageId) {
        throw error ?? new Error('Prepared share unavailable');
      }
      sharePreparedMessage(data.preparedMessageId);
      triggerHaptic('success');
    } catch {
      triggerHaptic('error');
      shareProduct(shopLink, activeShop.name);
    } finally {
      setSharePending(false);
    }
  };

  const kpiCards = [
    {
      key: 'orders',
      label: t('merchant.dashboard.totalOrders'),
      value: recentOrdersQuery.data
        ? formatNumber(toNumber(recentOrdersQuery.data.total), lang)
        : '—',
      icon: ShoppingBag,
      to: '/merchant/orders',
      accent: 'text-primary-text',
      frame: 'bg-primary/10',
    },
    {
      key: 'pending',
      label: t('merchant.dashboard.pendingOrders'),
      value: pendingOrdersSummary.data
        ? formatNumber(toNumber(pendingOrdersSummary.data.total), lang)
        : '—',
      icon: Clock,
      to: '/merchant/orders',
      accent: 'text-warning-foreground',
      frame: 'bg-warning-soft',
    },
    {
      key: 'products',
      label: t('merchant.dashboard.totalProducts'),
      value: productsSummary.data ? formatNumber(toNumber(productsSummary.data.total), lang) : '—',
      icon: Package,
      to: '/merchant/products',
      accent: 'text-primary-text',
      frame: 'bg-primary/10',
    },
    {
      key: 'customers',
      label: t('merchant.dashboard.totalCustomers'),
      value: customersSummary.data
        ? formatNumber(toNumber(customersSummary.data.total), lang)
        : '—',
      icon: Users,
      to: '/merchant/customers',
      accent: 'text-primary-text',
      frame: 'bg-primary/10',
    },
  ] as const;

  const pendingItems = pendingOrdersSummary.data?.items ?? [];
  const receiptOrders = pendingItems
    .filter((order) => order.paymentStatus === 'ReceiptSubmitted')
    .slice(0, URGENT_ROWS_PER_GROUP);
  const newOrders = pendingItems
    .filter((order) => order.paymentStatus !== 'ReceiptSubmitted')
    .slice(0, URGENT_ROWS_PER_GROUP);
  const urgentRows = receiptOrders.length + newOrders.length;

  const listQueriesLoading =
    (pendingOrdersSummary.isLoading && !pendingOrdersSummary.data) ||
    (recentOrdersQuery.isLoading && !recentOrdersQuery.data);
  const listQueriesFailed = pendingOrdersSummary.isError || recentOrdersQuery.isError;

  const retryLists = () => {
    void pendingOrdersSummary.refetch();
    void recentOrdersQuery.refetch();
  };

  /**
   * Wave 10 A-1 — both order lists render through this one function, so their
   * grids are byte-identical (`kind` only decides the in-row action and whether
   * the row is a link or an in-place button).
   */
  const renderOrderRow = (order: OrderSummary, kind: 'receipt' | 'order' | 'recent') => {
    const rowContent = (
      <>
        {/* start column — physical right in RTL */}
        <span className="min-w-0 space-y-1">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <bdi
              dir="ltr"
              className="inline-block shrink-0 tabular-nums text-sm font-semibold text-primary-text [unicode-bidi:isolate]"
            >
              #{formatOrderCode(order.id, order.orderNumber, lang)}
            </bdi>
            {order.status !== 'Cancelled' ? <PaymentPill status={order.paymentStatus} /> : null}
          </span>
          {/* Row 2 owns its own full width for the name, the date and the city. */}
          <span className="block truncate text-caption tabular-nums text-muted-foreground [unicode-bidi:isolate]">
            <bdi>{order.customerDisplayName ?? t('orders.guestCustomer')}</bdi>
            <span aria-hidden="true"> · </span>
            <bdi>{formatDate(order.placedAt, lang)}</bdi>
            {order.shippingCity ? (
              <>
                <span aria-hidden="true"> · </span>
                <bdi>{order.shippingCity}</bdi>
              </>
            ) : null}
          </span>
        </span>

        {/* end column — physical left in RTL */}
        <span className="flex shrink-0 flex-col items-end gap-1 text-end">
          <bdi className="shrink-0 whitespace-nowrap tabular-nums text-sm font-bold text-foreground">
            {formatOrderMoney(order.totalAmount, order.currency, shopCurrency, lang)}
          </bdi>
          {kind === 'recent' ? null : (
            <span className="flex items-center gap-1 whitespace-nowrap text-caption text-primary-text">
              <span>
                {kind === 'receipt'
                  ? t('merchant.dashboard.urgentReceiptAction')
                  : t('merchant.dashboard.urgentOrderAction')}
              </span>
              <ChevronRight
                className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </span>
          )}
        </span>
      </>
    );

    // W7-11 — a receipt row opens the review modal in place; the other pending
    // rows and every recent row keep their one-tap route to the orders list.
    return kind === 'receipt' ? (
      <button
        key={`${kind}-${order.id}`}
        type="button"
        className={ORDER_ROW_CLASS}
        onClick={() => setReviewOrderId(order.id)}
      >
        {rowContent}
      </button>
    ) : (
      <Link key={`${kind}-${order.id}`} to="/merchant/orders" className={ORDER_ROW_CLASS}>
        {rowContent}
      </Link>
    );
  };

  return (
    <div className="space-y-4">
      <h1 className="text-page-title text-foreground">{t('merchant.dashboard.title')}</h1>

      <ul className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {kpiCards.map(({ key, label, value, icon: Icon, to, accent, frame }) => (
          <li key={key}>
            <Link
              to={to}
              className="group block cursor-pointer rounded-card transition-transform active:scale-[0.99] motion-reduce:transition-none"
            >
              <Card className="flex min-h-11 flex-col gap-1.5 px-3 py-2.5 transition-colors group-hover:border-primary/40 group-hover:bg-muted group-active:bg-muted">
                <div className="flex items-start justify-between gap-2">
                  {/* Wave 10 B-3 — the icon sits in a soft squircle frame. */}
                  <span
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-control',
                      frame,
                    )}
                    aria-hidden="true"
                  >
                    <Icon className={cn('size-4', accent)} strokeWidth={1.75} />
                  </span>
                  <ChevronRight
                    className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </div>
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-start text-caption text-muted-foreground">{label}</p>
                  {/* Tier-1 (DESIGN_SPEC §1): the KPI figure is the one blue moment. */}
                  <p className="shrink-0 text-kpi tabular-nums text-primary-text">{value}</p>
                </div>
              </Card>
            </Link>
          </li>
        ))}
      </ul>

      {listQueriesLoading ? (
        <SkeletonGroup variant="row" count={3} label={t('app.loading')} />
      ) : listQueriesFailed ? (
        <ErrorState
          message={t('merchant.dashboard.loadError')}
          onRetry={retryLists}
        />
      ) : (
        <>
          {urgentRows > 0 ? (
            <Card className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-section-title text-foreground">
                  {t('merchant.dashboard.urgentTitle')}
                </h2>
                <div className="flex items-center gap-2">
                  {/* D5 — the urgent card lists receipt-awaiting-review + new
                      pending orders, so its subtitle names the review queue
                      instead of reusing the KPI pending-orders total. */}
                  <p className="text-caption tabular-nums text-muted-foreground">
                    {t('merchant.dashboard.urgentReviewCount', {
                      count: formatNumber(urgentRows, lang),
                    })}
                  </p>
                  {/* §5.4.1 — the urgent card only ever shows a slice of the pending
                      queue, so it needs its own way out to the full list. */}
                  <Link
                    to="/merchant/orders"
                    className="min-h-11 inline-flex items-center gap-1 text-caption font-medium text-primary-text underline-offset-2 hover:underline"
                  >
                    <span>{t('merchant.dashboard.viewAll')}</span>
                    <ChevronRight
                      className="size-4 shrink-0 rtl:rotate-180"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </Link>
                </div>
              </div>

              <div className="divide-y divide-border">
                {receiptOrders.length > 0 ? (
                  <>
                    <p className="text-caption pb-1 pt-2 text-muted-foreground">
                      {t('merchant.dashboard.urgentReceiptGroup')}
                    </p>
                    {receiptOrders.map((order) => renderOrderRow(order, 'receipt'))}
                  </>
                ) : null}
                {newOrders.length > 0 ? (
                  <>
                    <p className="text-caption pb-1 pt-2 text-muted-foreground">
                      {t('merchant.dashboard.urgentNewOrderGroup')}
                    </p>
                    {newOrders.map((order) => renderOrderRow(order, 'order'))}
                  </>
                ) : null}
              </div>
            </Card>
          ) : null}

          <Card className="space-y-2">
            <h2 className="text-section-title text-foreground">
              {t('merchant.dashboard.recentOrders')}
            </h2>

            {!recentOrdersQuery.data || recentOrdersQuery.data.items.length === 0 ? (
              <EmptyState
                embedded
                icon={<ShoppingBag className="size-6" aria-hidden="true" />}
                title={t('merchant.dashboard.noRecentOrders')}
                description={t('merchant.dashboard.noRecentOrdersHint')}
              />
            ) : (
              <div className="divide-y divide-border">
                {recentOrdersQuery.data.items.map((order) => renderOrderRow(order, 'recent'))}
              </div>
            )}
          </Card>
        </>
      )}

      <Card className="space-y-3">
        <div className="flex items-start gap-3">
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-control bg-primary/15 text-primary-text"
            aria-hidden="true"
          >
            <Send className="size-4" />
          </span>
          <div className="min-w-0 space-y-1">
            <h2 className="text-section-title text-foreground">{t('merchant.dashboard.shopLinkTitle')}</h2>
            <p className="text-caption text-muted-foreground">
              {t('merchant.dashboard.shopLinkHint')}
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              className="w-full px-3 text-caption"
              disabled={!shopLink}
              onClick={() => void handleCopyLink()}
            >
              {copyState === 'copied' ? (
                <Check className="size-4 shrink-0 text-primary-foreground" aria-hidden="true" />
              ) : (
                <Copy className="size-4 shrink-0" aria-hidden="true" />
              )}
              <span className="min-w-0 truncate whitespace-nowrap">
                {copyState === 'copied' ? t('merchant.linkCopied') : t('merchant.copyShopLink')}
              </span>
            </Button>

            <Button
              type="button"
              variant="outline"
              className="w-full px-3 text-caption"
              disabled={!shopLink || sharePending}
              aria-busy={sharePending || undefined}
              onClick={() => void handleShare()}
            >
              <Send className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate whitespace-nowrap">
                {sharePending ? t('merchant.sharePreparing') : t('merchant.shareInTelegram')}
              </span>
            </Button>
          </div>

          <Button
            type="button"
            variant="outline"
            className="w-full px-3 text-caption"
            onClick={() => {
              triggerHaptic('light');
              setQrOpen(true);
            }}
          >
            <QrCode className="size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate whitespace-nowrap">{t('merchant.share.qrShop')}</span>
          </Button>

          {previewPath ? (
            <Button asChild variant="outline" className="w-full gap-1.5">
              <Link to={previewPath}>
                <Store className="size-4 shrink-0 text-primary-text" aria-hidden="true" />
                <span>{t('merchant.previewStorefront')}</span>
                <ChevronRight
                  className="ms-auto size-4 text-primary-text rtl:rotate-180"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </Link>
            </Button>
          ) : null}
        </div>

        <p role="status" aria-live="polite" className="text-caption text-muted-foreground">
          {copyState === 'copied' ? t('merchant.dashboard.shopLinkCopied') : ''}
        </p>

        {copyState === 'failed' ? (
          <p
            role="alert"
            className="text-caption rounded-control border border-warning-foreground/40 bg-warning-soft px-3 py-2 text-warning-foreground"
          >
            {t('merchant.copyFailed')}
          </p>
        ) : null}
      </Card>

      {/* W7-11 — the receipt review happens here, not on a route change. */}
      {reviewOrderId ? (
        <ReceiptReviewModal
          tenantKey={tenantKey}
          orderId={reviewOrderId}
          readOnly={!can('orders.manage')}
          onClose={() => setReviewOrderId(null)}
        />
      ) : null}

      <ShopShareDialog open={qrOpen} onClose={() => setQrOpen(false)} />
    </div>
  );
}

/**
 * W7-11 — the dashboard's «بررسی فیش» surface. The detail query deliberately
 * reuses the orders page's exact key (`['merchant', tenantKey, 'order-detail',
 * id]`), so both surfaces read one cached order object; the shared
 * `ReceiptReviewPanel` owns the decision mutation and the invalidation list, and
 * its `onDecided` closes this dialog, which leaves the dashboard queries behind
 * it marked stale (and therefore refetched).
 */
function ReceiptReviewModal({
  tenantKey,
  orderId,
  readOnly,
  onClose,
}: {
  tenantKey: string;
  orderId: string;
  readOnly: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();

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

  return (
    <ModalDialog open title={t('merchant.dashboard.urgentReceiptAction')} onClose={onClose}>
      {detailQuery.isLoading ? (
        <SkeletonGroup variant="row" count={3} />
      ) : detailQuery.isError || !detailQuery.data ? (
        <ErrorState onRetry={() => void detailQuery.refetch()} />
      ) : (
        <ReceiptReviewPanel
          tenantKey={tenantKey}
          orderId={orderId}
          order={detailQuery.data}
          readOnly={readOnly}
          onDecided={onClose}
        />
      )}
    </ModalDialog>
  );
}
