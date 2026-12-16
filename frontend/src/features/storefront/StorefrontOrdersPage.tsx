import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, RefreshCw, RotateCcw, ShoppingBag } from '@/shared/ui/icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, problemMessage } from '@/shared/api/client';
import { formatDate, formatMoney, formatNumber, formatOrderCode, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { Pagination } from '@/shared/ui/pagination';
import { PaymentStatusBadge } from '@/shared/ui/payment-badge';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import { OrderStatusBadge } from '@/shared/ui/status-badge';
import { useReorderOrder, type ReorderLine } from './cart-context';
import { NotificationPreferencesCard } from './NotificationPreferencesCard';

/** Q-C3-2 — fixed scan order; a group with no orders is omitted. */
const STATUS_ORDER = ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered', 'Cancelled'];

/**
 * D-W2 — the list rows only carry an `OrderSummaryDto`, so the item lines a repeat needs
 * are read from the order detail route the row already links to. Only the line identity
 * (`productId`, `quantity`, and since v0.7.0 the snapshot `variantId`) is taken; the
 * snapshot price/name are never reused for the cart.
 */
async function fetchReorderLines(shopSlug: string, orderId: string): Promise<ReorderLine[]> {
  const { data, error } = await apiClient.GET('/api/v1/storefront/{shopSlug}/orders/{id}', {
    params: { path: { shopSlug, id: orderId } },
  });
  if (error || !data) {
    throw error ?? new Error('order_detail_failed');
  }
  return data.items.map((item) => ({
    productId: item.productId,
    quantity: toNumber(item.quantity, 0),
    variantId: item.variantId ?? null,
    variantOptions: item.variantOptions?.map(({ name, value }) => ({ name, value })),
  }));
}

export function StorefrontOrdersPage() {
  const { t, i18n } = useTranslation();
  const { shopSlug = '' } = useParams();
  const { status: authStatus } = useAuth();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const { status: reorderStatus, reorder } = useReorderOrder();

  const lang = normalizeLanguage(i18n.language);
  const isAuthenticated = authStatus === 'authenticated';

  const ordersQuery = useQuery({
    queryKey: ['storefront-orders', shopSlug, page],
    enabled: isAuthenticated && Boolean(shopSlug),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/storefront/{shopSlug}/orders', {
        params: { path: { shopSlug }, query: { page, pageSize: 20 } },
      });
      if (error || !data) {
        throw new Error('Failed to load orders');
      }
      return data;
    },
  });

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-lg py-4">
        <EmptyState
          icon={<ShoppingBag className="size-6" aria-hidden="true" />}
          title={t('storefront.myOrdersTitle')}
          description={t('storefront.myOrdersLoginRequired')}
          action={
            <Button asChild>
              <Link to="/auth">{t('storefront.goToSignIn')}</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const items = ordersQuery.data?.items ?? [];
  // Unknown future statuses still render, after the fixed block, never dropped.
  const statuses = [
    ...STATUS_ORDER,
    ...new Set(items.map((order) => order.status).filter((s) => !STATUS_ORDER.includes(s))),
  ];
  const groups = statuses
    .map((status) => ({ status, orders: items.filter((order) => order.status === status) }))
    .filter((group) => group.orders.length > 0);

  const total = toNumber(ordersQuery.data?.total, 0);
  const pageSize = toNumber(ordersQuery.data?.pageSize, 20);

  const handleReorder = (orderId: string) => {
    void reorder(orderId, () =>
      queryClient.fetchQuery({
        queryKey: ['storefront-order-items', shopSlug, orderId],
        staleTime: 0,
        queryFn: () => fetchReorderLines(shopSlug, orderId),
      }),
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-page-title text-foreground">{t('storefront.myOrdersTitle')}</h1>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void ordersQuery.refetch()}
        >
          <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
          <span>{t('common.refresh')}</span>
        </Button>
      </div>

      {/* v0.6.0-f2b — the promotional-message opt-out lives here, next to the
          orders it never silences (§5.3). */}
      <NotificationPreferencesCard shopSlug={shopSlug} />

      {ordersQuery.isLoading ? (
        <LoadingState rows={3} />
      ) : ordersQuery.isError ? (
        <ErrorState onRetry={() => void ordersQuery.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<ShoppingBag className="size-6" aria-hidden="true" />}
          title=""
          description={t('storefront.myOrdersEmpty')}
          action={
            <Button asChild>
              <Link to={`/s/${shopSlug}`}>{t('storefront.continueShopping')}</Link>
            </Button>
          }
        />
      ) : (
        <>
          {groups.map((group) => (
            <section
              key={group.status}
              data-testid="orders-group"
              data-status={group.status}
              className="space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-section-title text-foreground">
                  {t(`orders.statuses.${group.status}`, group.status)}
                </h2>
                <span
                  data-testid="orders-group-count"
                  className="tabular-nums text-caption text-muted-foreground"
                >
                  {group.orders.length}
                </span>
              </div>

              <ul data-testid="orders-list" className="space-y-2">
                {group.orders.map((order) => {
                  const code = formatOrderCode(order.id, order.orderNumber, lang);
                  const rowStatus = reorderStatus?.orderId === order.id ? reorderStatus : null;
                  const busy = rowStatus?.phase === 'busy';
                  return (
                    <li
                      key={order.id}
                      data-testid="order-row"
                      data-order-id={order.id}
                      data-status={order.status}
                    >
                      <article className="relative isolate rounded-card border border-border bg-card">
                        <div className="pointer-events-none flex flex-col gap-1.5 p-3 pb-2 pe-10">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="tabular-nums text-sm font-bold text-primary-text">
                              <span dir="ltr" className="inline-block [unicode-bidi:isolate]">
                                {t('orders.orderCode', { code })}
                              </span>
                            </span>
                            <span className="tabular-nums text-sm font-bold text-foreground">
                              {formatMoney(order.totalAmount, order.currency, lang)}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <OrderStatusBadge status={order.status} />
                            <PaymentStatusBadge status={order.paymentStatus} />
                          </div>

                          <p className="tabular-nums text-caption text-muted-foreground">
                            {formatDate(order.placedAt, lang)}
                            {order.shippingCity ? ` · ${order.shippingCity}` : ''}
                          </p>

                          {order.trackingCode ? (
                            <p className="text-caption text-primary-text">
                              <span dir="ltr" className="[unicode-bidi:isolate]">
                                {order.trackingCode}
                              </span>
                            </p>
                          ) : null}
                        </div>

                        {/* Action slot — `z-20` keeps it above the stretched row link. */}
                        <div className="relative z-20 flex flex-wrap items-center justify-between gap-2 px-3 pb-3 pe-10">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="shrink-0"
                            disabled={busy}
                            onClick={() => handleReorder(order.id)}
                          >
                            <RotateCcw
                              className="size-4"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span>
                              {busy
                                ? t('storefront.repeatOrderBusy')
                                : t('storefront.repeatOrder')}
                            </span>
                          </Button>

                          {rowStatus?.phase === 'done' ? (
                            <div
                              role="status"
                              className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-caption"
                            >
                              {rowStatus.added > 0 ? (
                                <span className="text-success-foreground">
                                  {t('storefront.repeatOrderSuccess', {
                                    count: formatNumber(rowStatus.added, lang),
                                  })}
                                </span>
                              ) : null}
                              {rowStatus.skipped > 0 ? (
                                <span className="text-warning-foreground">
                                  {t('storefront.repeatOrderSkipped', {
                                    count: formatNumber(rowStatus.skipped, lang),
                                  })}
                                </span>
                              ) : null}
                              <Link
                                to={`/s/${shopSlug}/cart`}
                                className="inline-flex min-h-11 items-center font-medium text-primary-text underline"
                              >
                                {t('storefront.viewCart')}
                              </Link>
                            </div>
                          ) : rowStatus?.phase === 'failed' ? (
                            <p
                              role="alert"
                              className="min-w-0 flex-1 text-caption text-destructive-soft-foreground"
                            >
                              {problemMessage(rowStatus.error, t, 'storefront.repeatOrderFailed')}
                            </p>
                          ) : null}
                        </div>

                        <ChevronRight
                          className="absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground rtl:rotate-180"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />

                        <Link
                          to={`/s/${shopSlug}/orders/${order.id}`}
                          className="absolute inset-0 z-10 rounded-card"
                        >
                          <span className="sr-only">{code}</span>
                        </Link>
                      </article>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          {total > pageSize ? (
            <div data-testid="orders-pagination">
              <Pagination
                page={toNumber(ordersQuery.data?.page, 1)}
                pageSize={pageSize}
                total={total}
                onPageChange={setPage}
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
