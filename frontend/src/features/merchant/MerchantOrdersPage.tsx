import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Eye,
  MapPin,
  RefreshCw,
  ShoppingBag,
  Truck,
  XCircle,
  ZoomIn,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, extractProblemCode, extractProblemMessage } from '@/shared/api/client';
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatOrderCode,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { ModalDialog } from '@/shared/ui/dialog';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { LightboxImage } from '@/shared/ui/lightbox-image';
import { Pagination } from '@/shared/ui/pagination';
import { PaymentStatusBadge } from '@/shared/ui/payment-badge';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { EmptyState, ErrorState } from '@/shared/ui/state-views';
import { OrderStatusBadge, type OrderStatusValue } from '@/shared/ui/status-badge';
import { getNextOrderStatuses, ORDER_STATUS_LIST } from './merchant-state';

/**
 * TASKS.md row 3.10 — merchant order list and receipt review.
 *
 * Two orthogonal axes are rendered as two labelled columns in every row and in the
 * detail header: the fulfilment status (`OrderStatusBadge`) and the payment status
 * (`PaymentStatusBadge`). They are never merged into a single badge.
 *
 * The fulfilment filter stays server-side on the existing query key
 * `['merchant', tenant, 'orders', page, status]`; the API exposes no payment-status
 * query parameter, so the payment filter is a page-scoped view filter and says so.
 */

/** Payment statuses in the order they are offered as filter chips. */
const PAYMENT_FILTER_ORDER = ['AwaitingReceipt', 'ReceiptSubmitted', 'Verified', 'Rejected'] as const;
type PaymentFilterValue = (typeof PAYMENT_FILTER_ORDER)[number];

export function MerchantOrdersPage() {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  const lang = normalizeLanguage(i18n.language);
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';

  const [statusFilter, setStatusFilter] = useState<OrderStatusValue | undefined>(undefined);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilterValue | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const ordersQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'orders', page, statusFilter ?? 'all'],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/orders', {
        params: {
          query: {
            page,
            pageSize: 20,
            status: statusFilter,
          },
        },
      });
      if (error || !data) {
        throw new Error('Failed to load orders');
      }
      return data;
    },
  });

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
  const hasActiveFilter = Boolean(statusFilter) || Boolean(paymentFilter);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="type-title text-foreground">{t('orders.title')}</h1>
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

        {paymentOptions.length > 0 ? (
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
        ) : null}

        {paymentFilter ? (
          <p className="type-caption text-muted-foreground">
            {t('orders.paymentFilterScopeHint')}
          </p>
        ) : null}
      </div>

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
                  <Check className="size-4 text-success" aria-hidden="true" />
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
          <div className="space-y-2.5">
            {visibleItems.map((order) => (
              <Card key={order.id} className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <span className="tabular-nums text-sm font-bold text-foreground">
                      #{formatOrderCode(order.id, order.orderNumber, lang)}
                    </span>
                    <p className="type-caption text-muted-foreground">
                      {order.customerDisplayName ?? t('orders.guestCustomer')} ·{' '}
                      {formatDate(order.placedAt, lang)}
                      {order.shippingCity ? ` · ${order.shippingCity}` : ''}
                    </p>
                  </div>
                  <span className="tabular-nums shrink-0 text-sm font-bold text-primary">
                    {formatMoney(order.totalAmount, order.currency, lang)}
                  </span>
                </div>

                {/* Fulfilment axis and payment axis, each with its own label. */}
                <div className="grid grid-cols-2 gap-3 border-t border-border pt-2.5">
                  <div className="min-w-0 space-y-1">
                    <p className="type-caption text-muted-foreground">
                      {t('orders.processingStatusColumn')}
                    </p>
                    <OrderStatusBadge status={order.status} />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <p className="type-caption text-muted-foreground">
                      {t('orders.paymentStatusColumn')}
                    </p>
                    {order.paymentStatus && order.paymentStatus !== 'NotRequired' ? (
                      <PaymentStatusBadge status={order.paymentStatus} />
                    ) : (
                      <span className="type-caption text-muted-foreground">
                        {t('orders.noPrepaymentRequired')}
                      </span>
                    )}
                  </div>
                </div>

                {order.trackingCode ? (
                  <p className="type-caption flex items-center gap-1 text-primary">
                    <Truck className="size-3.5 shrink-0" aria-hidden="true" />
                    <span dir="ltr" className="tabular-nums">
                      {order.trackingCode}
                    </span>
                  </p>
                ) : null}

                {order.note ? (
                  <p className="type-caption line-clamp-1 text-muted-foreground">{order.note}</p>
                ) : null}

                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setSelectedOrderId(order.id)}
                  >
                    <Eye className="size-4" aria-hidden="true" />
                    <span>{t('orders.viewDetails')}</span>
                  </Button>
                </div>
              </Card>
            ))}
          </div>

          <Pagination
            page={toNumber(ordersQuery.data.page, 1)}
            pageSize={toNumber(ordersQuery.data.pageSize, 20)}
            total={toNumber(ordersQuery.data.total, 0)}
            onPageChange={setPage}
          />
        </>
      )}

      {selectedOrderId ? (
        <OrderDetailModal
          tenantKey={tenantKey}
          orderId={selectedOrderId}
          onClose={() => setSelectedOrderId(null)}
        />
      ) : null}
    </div>
  );
}

function OrderDetailModal({
  tenantKey,
  orderId,
  onClose,
}: {
  tenantKey: string;
  orderId: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);

  const [reason, setReason] = useState('');
  const [carrierName, setCarrierName] = useState('');
  const [trackingCode, setTrackingCode] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [trackingCopied, setTrackingCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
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

  const invalidateAllOrderQueries = () => {
    void queryClient.invalidateQueries({
      queryKey: ['merchant', tenantKey, 'order-detail', orderId],
    });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'orders'] });
    void queryClient.invalidateQueries({
      queryKey: ['merchant', tenantKey, 'kpi-pending-orders'],
    });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'recent-orders'] });
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'products'] });
  };

  const transitionMutation = useMutation({
    mutationFn: async (targetStatus: OrderStatusValue) => {
      const current = detailQuery.data;
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/orders/{id}/status', {
        params: { path: { id: orderId } },
        body: {
          status: targetStatus,
          reason: reason.trim() || null,
          rowVersion: current ? toNumber(current.rowVersion) : null,
          carrierName: targetStatus === 'Shipped' ? carrierName.trim() || null : null,
          trackingCode: targetStatus === 'Shipped' ? trackingCode.trim() || null : null,
        },
      });
      if (error || !data) {
        throw error ?? new Error('Status update failed');
      }
      return data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      setReason('');
      setCarrierName('');
      setTrackingCode('');
      setConfirmCancel(false);
      setErrorMsg(null);
      invalidateAllOrderQueries();
    },
    onError: (err) => {
      triggerHaptic('error');
      const code = extractProblemCode(err);
      setErrorMsg(
        code === 'concurrency_conflict'
          ? t('orders.concurrencyConflict')
          : extractProblemMessage(err, t('app.errorGeneric')),
      );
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
      invalidateAllOrderQueries();
    },
    onError: (err) => {
      triggerHaptic('error');
      setPaymentError(extractProblemMessage(err, t('app.errorGeneric')));
    },
  });

  const order = detailQuery.data;
  const nextStatuses = order ? getNextOrderStatuses(order.status) : [];
  const canMoveToShipped = nextStatuses.includes('Shipped');
  const orderCode = order
    ? formatOrderCode(order.id, order.orderNumber, lang)
    : orderId.slice(0, 8).toUpperCase();

  const handleCopyTracking = async () => {
    if (!order?.trackingCode) {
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
    order?.paymentMethod === 'CardToCard' && order.paymentStatus === 'ReceiptSubmitted';
  const receiptImages = order?.receiptUrl
    ? [{ src: order.receiptUrl, alt: t('orders.receiptImageAlt') }]
    : [];

  return (
    <ModalDialog
      open
      title={t('orders.orderNumber', { id: orderCode })}
      onClose={onClose}
    >
      {detailQuery.isLoading ? (
        <SkeletonGroup variant="row" count={3} />
      ) : detailQuery.isError || !order ? (
        <ErrorState onRetry={() => void detailQuery.refetch()} />
      ) : (
        <div className="space-y-4">
          <div className="space-y-3 rounded-lg border border-border bg-background p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="type-caption text-muted-foreground">{t('orders.customer')}</p>
                <p className="text-sm font-semibold text-foreground">
                  {order.customerDisplayName ?? t('orders.guestCustomer')}
                </p>
                <p className="type-caption tabular-nums text-muted-foreground">
                  {formatDateTime(order.placedAt, lang)}
                </p>
              </div>
              <span className="tabular-nums shrink-0 text-base font-bold text-primary">
                {formatMoney(order.totalAmount, order.currency, lang)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 border-t border-border pt-2.5">
              <div className="min-w-0 space-y-1">
                <p className="type-caption text-muted-foreground">
                  {t('orders.processingStatusColumn')}
                </p>
                <OrderStatusBadge status={order.status} />
              </div>
              <div className="min-w-0 space-y-1">
                <p className="type-caption text-muted-foreground">
                  {t('orders.paymentStatusColumn')}
                </p>
                {order.paymentStatus && order.paymentStatus !== 'NotRequired' ? (
                  <PaymentStatusBadge status={order.paymentStatus} />
                ) : (
                  <span className="type-caption text-muted-foreground">
                    {t('orders.noPrepaymentRequired')}
                  </span>
                )}
              </div>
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

          {/* Bank-verification banner: the merchant must match this amount in the bank. */}
          {awaitingBankReview ? (
            <div
              role="status"
              className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-warning"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <p className="type-caption font-semibold">{t('orders.fakeReceiptWarning')}</p>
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
                  <dd className="tabular-nums text-sm font-bold text-foreground">
                    #{orderCode}
                  </dd>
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
              <p className="type-caption font-medium text-muted-foreground">{t('orders.note')}</p>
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
                    className="block min-h-11 w-full cursor-pointer overflow-hidden rounded-lg border border-border-strong bg-surface-elevated"
                  >
                    <img
                      src={order.receiptUrl}
                      alt={t('orders.receiptImageAlt')}
                      className="max-h-64 w-full object-contain"
                    />
                  </button>
                  <p className="type-caption flex items-center gap-1.5 text-muted-foreground">
                    <ZoomIn className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t('orders.tapToZoomReceipt')}</span>
                  </p>
                </div>
              ) : null}

              {order.paymentStatus === 'Rejected' && order.paymentRejectionReason ? (
                <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  <strong>{t('orders.rejectionReasonTitle')}:</strong>{' '}
                  {order.paymentRejectionReason}
                </p>
              ) : null}

              {order.status === 'Pending' && order.paymentStatus === 'ReceiptSubmitted' ? (
                <div className="space-y-3 border-t border-border pt-3">
                  <div className="space-y-1">
                    <Label htmlFor="payment-reject-reason">
                      {t('orders.rejectReasonLabel')}
                    </Label>
                    <Input
                      id="payment-reject-reason"
                      maxLength={500}
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder={t('orders.rejectReasonPlaceholder')}
                    />
                  </div>

                  {paymentError ? (
                    <p role="alert" className="text-xs text-destructive">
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

          {/* Delivery & Address Snapshot */}
          {order.shippingMethodNameSnapshot || order.shippingAddressSnapshot ? (
            <div className="space-y-2 rounded-lg border border-border bg-background p-3">
              <div className="flex items-center gap-2">
                <MapPin className="size-4 text-primary" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-foreground">
                  {t('orders.shippingInfoTitle')}
                </h3>
              </div>
              <div className="space-y-1 text-xs">
                {order.shippingMethodNameSnapshot ? (
                  <p className="text-foreground">
                    <span className="text-muted-foreground">
                      {t('orders.shippingMethodLabel')}:{' '}
                    </span>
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
                    {t('orders.postalCodeLabel')}:{' '}
                    <span dir="ltr">{order.shippingPostalCode}</span>
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Recorded Shipment Tracking Info */}
          {order.carrierName || order.trackingCode ? (
            <div className="space-y-2 rounded-lg border border-success/30 bg-background p-3">
              <div className="flex items-center gap-2">
                <Truck className="size-4 text-success" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-foreground">
                  {t('orders.trackingTitle')}
                </h3>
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
                        <Check className="size-3.5 text-success" aria-hidden="true" />
                      ) : (
                        <Copy className="size-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {trackingCopied
                          ? t('orders.trackingCopied')
                          : t('orders.copyTrackingCode')}
                      </span>
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Items */}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-foreground">{t('orders.itemsTitle')}</h3>
            <div className="divide-y divide-border rounded-lg border border-border bg-background">
              {order.items.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {item.productNameSnapshot}
                    </p>
                    <p className="tabular-nums text-xs text-muted-foreground">
                      {t('orders.quantity', { count: formatNumber(toNumber(item.quantity), lang) })}{' '}
                      × {formatMoney(item.unitPrice, order.currency, lang)}
                    </p>
                  </div>
                  <span className="tabular-nums shrink-0 font-semibold text-foreground">
                    {formatMoney(item.lineTotal, order.currency, lang)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Transition controls */}
          <div className="space-y-3 rounded-lg border border-border bg-background p-3">
            <h3 className="text-sm font-semibold text-foreground">
              {t('orders.transitionTitle')}
            </h3>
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

            {errorMsg ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMsg}
              </p>
            ) : null}
          </div>

          {/* Status History Timeline */}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-foreground">{t('orders.timelineTitle')}</h3>
            <ol className="space-y-2">
              {order.statusHistory.map((entry) => {
                const roleLabel = entry.actorRole
                  ? t(`roles.${entry.actorRole}`, { defaultValue: entry.actorRole })
                  : null;
                // The creation event has no previous status, and the API omits null-valued
                // properties (`DefaultIgnoreCondition = WhenWritingNull`), so it arrives
                // with `fromStatus` missing entirely. `== null` covers null and undefined;
                // this is the single place that decision is made.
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
                        {roleLabel ? (
                          <span className="text-muted-foreground">({roleLabel})</span>
                        ) : null}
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
        </div>
      )}

      <LightboxImage
        open={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        images={receiptImages}
        title={t('orders.receiptImageAlt')}
      />
    </ModalDialog>
  );
}
